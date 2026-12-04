// The Spark-style executor, with fake ports instead of the cluster (ADR 0002): a map
// task writes one shuffle file and reports its MapStatus; a reduce task reads its
// partition of every file; a broadcast is fetched and built once per executor and
// shared by its tasks; a file another executor on the same node wrote is read with no
// network; a failed task leaves nothing behind; RemoveShuffle and RemoveBroadcast
// free what they name.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { Database } from "../../../src/api/database.ts";
import type { Row } from "../../../src/core/types.ts";
import { ExecutionError, ExtensionError, OutOfDiskError, OutOfMemoryError } from "../../../src/core/errors.ts";
import { Executor, taskFailure, type LaunchTask } from "../../../src/engines/spark/executor/executor.ts";
import type { ExecutorPorts, NodeAccount, RowBlock, TaskClock } from "../../../src/engines/spark/executor/ports.ts";
import { planSpark } from "../../../src/engines/spark/physical/planner.ts";
import { cutStages, type StagePlan } from "../../../src/engines/spark/physical/stages.ts";
import type { ExecutorEvent, ShuffleInput } from "../../../src/engines/spark/protocol.ts";
import { tables } from "../../helpers/db.ts";

/** An account that only counts the bytes reserved in it. */
const account = (): NodeAccount & { used: number } => {
  const a = { node: 0, used: 0, free: Infinity, reserve(bytes: number) { a.used += bytes; }, release(bytes: number) { a.used -= bytes; } };
  return a;
};

/** What the executor holds of `kind`, by its memory manager. */
const holding = (e: Executor, kind: string) => [...e.memory.state().memory.held, ...e.memory.state().disk.held].filter((g) => g.kind === kind);

/** Ports that keep blocks in a map, count the node's memory and disk, and time nothing. */
function fakePorts(node: { blocks: Map<number, RowBlock>; memory: NodeAccount; disk: NodeAccount; fetched: number[]; network: number[]; fetches: [number, number][] }, others: Map<number, Map<number, RowBlock>> = new Map()): ExecutorPorts {
  let next = 0;
  const clock = (): TaskClock => ({
    measured: false, cpu() {}, cpuTaken() {}, readStorage() {}, writeDisk() {}, readDisk() {}, network: (b) => { node.network.push(b); },
    fetch: (n, b) => { node.fetches.push([n, b]); },
    end: () => ({ start: 0, end: 1, time: { cpu: 0, storage: 0, network: 0, spill_write: 0, spill_read: 0 }, segments: [] }),
  });
  return {
    begin: () => clock(),
    readBlock: (n, id) => {
      const b = (others.get(n) ?? node.blocks).get(id);
      return b ? { kind: "ok", rows: b.rows } : { kind: "missing" };
    },
    fetchBroadcast: (b) => {
      node.fetched.push(b);
      return [[1, "one"], [2, "two"]];
    },
    memory: node.memory,
    disk: node.disk,
    blocks: {
      put: (rows: readonly Row[]) => {
        const b: RowBlock = { id: next++, rows, bytes: rows.length * 10, spilled: false };
        node.blocks.set(b.id, b);
        return b;
      },
      drop: (id) => { node.blocks.delete(id); },
    },
  };
}

describe("Spark-style executor", () => {
  let db: Database;
  before(async () => {
    db = await tables({
      t: { columns: [["k", "int"], ["v", "int"]], rows: Array.from({ length: 40 }, (_, i) => [i % 2 ? 1 : 2, i]) },
      d: { columns: [["k", "int"], ["name", "string"]], rows: [[1, "one"], [2, "two"]] },
    }, 10);
  });

  const plan = (sql: string, broadcastThreshold = -1): StagePlan => cutStages(planSpark(db.compile(sql).optimized, db.reader, { broadcastThreshold, shufflePartitions: 2 }));
  const launch = (stage: number, partition: number, shuffles: ShuffleInput[] = [], broadcasts: readonly number[] = [], tid = 0): LaunchTask =>
    ({ type: "LaunchTask", executor: 0, tid, stage, stageAttempt: 0, partition, attempt: 0, slot: 0, shuffles, broadcasts });
  const event = (e: Executor): ExecutorEvent => {
    const x = e.outbox.shift();
    assert.ok(x, "an event");
    return x.event;
  };

  test("a map task writes one shuffle file; a reduce task reads its partition of it", async () => {
    const p = plan("select k, count(*) from t group by k");
    const node = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [], network: [], fetches: [] };
    const e = new Executor(0, 0, p, 2, 1 << 20, 64, fakePorts(node));
    e.handle(launch(0, 0), 0);
    assert.deepEqual(e.waiting().map((w) => w.slot), [0]);
    await e.prepare(e.slots[0]!);
    e.run(0, 0);
    const done = event(e);
    assert.equal(done.type, "TaskFinished");
    const ms = done.type === "TaskFinished" ? done.mapStatus : null;
    assert.ok(ms, "a MapStatus");
    assert.equal(ms.offsets.length, 3, "an index: where each of 2 partitions starts, and the end");
    assert.equal(e.blocks.state().shuffle_files.length, 1);
    assert.deepEqual(holding(e, "task"), [], "the task's memory is freed");
    assert.equal(node.memory.used, 0);
    // the reduce side: each of 2 partitions reads its rows of the file
    let rows = 0;
    for (const part of [0, 1]) {
      e.handle(launch(1, part, [{ shuffle: 0, maps: [ms] }], [], 1 + part), 1);
      e.run(0, 1);
      const r = event(e);
      assert.equal(r.type, "TaskFinished");
      if (r.type === "TaskFinished") rows += r.rows?.length ?? 0;
    }
    assert.equal(rows, 2, "the two keys, one per partition or both in one");
    e.handle({ type: "RemoveShuffle", executor: 0, shuffle: 0 }, 2);
    assert.equal(e.blocks.state().shuffle_files.length, 0);
    assert.deepEqual(holding(e, "shuffle"), []);
    assert.equal(node.disk.used, 0);
    assert.deepEqual(node.fetches, [], "its own shuffle file is read with no network");
  });

  test("a reduce task reads a shuffle file another node holds by fetching it from that node", async () => {
    const p = plan("select k, count(*) from t group by k");
    const mapNode = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [], network: [], fetches: [] };
    const mapper = new Executor(0, 0, p, 1, 1 << 20, 64, fakePorts(mapNode));
    mapper.handle(launch(0, 0), 0);
    await mapper.prepare(mapper.slots[0]!);
    mapper.run(0, 0);
    const done = event(mapper);
    const ms = done.type === "TaskFinished" ? done.mapStatus : null;
    assert.ok(ms, "a MapStatus");
    // executor 1, on node 1, reads the file executor 0 wrote on node 0
    const reduceNode = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [], network: [] as number[], fetches: [] as [number, number][] };
    const reducer = new Executor(1, 1, p, 1, 1 << 20, 64, fakePorts(reduceNode, new Map([[0, mapNode.blocks]])));
    let rows = 0;
    for (const part of [0, 1]) {
      reducer.handle({ ...launch(1, part, [{ shuffle: 0, maps: [ms] }], [], 1 + part), executor: 1 }, 1);
      reducer.run(0, 1);
      const r = event(reducer);
      assert.equal(r.type, "TaskFinished");
      if (r.type === "TaskFinished") rows += r.rows?.length ?? 0;
    }
    assert.equal(rows, 2);
    // every partition with rows in the file is fetched from node 0, with its bytes
    const expected = ms.bytes.map((b, part) => [part, b] as const).filter(([part]) => (ms.offsets[part + 1] ?? 0) > (ms.offsets[part] ?? 0)).map(([, b]): [number, number] => [0, b]);
    assert.ok(expected.length > 0);
    assert.deepEqual(reduceNode.fetches, expected);
    // the only network traffic besides the fetches is the rows sent to the driver
    assert.equal(reduceNode.network.length, 2, "one result send per task, no shuffle read over network()");
  });

  test("a reduce task reads a shuffle file another executor on its own node wrote, with no network", async () => {
    const p = plan("select k, count(*) from t group by k");
    // executors 0 and 1 both run on node 0: they share its block store
    const node0 = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [], network: [] as number[], fetches: [] as [number, number][] };
    const mapper = new Executor(0, 0, p, 1, 1 << 20, 64, fakePorts(node0));
    mapper.handle(launch(0, 0), 0);
    await mapper.prepare(mapper.slots[0]!);
    mapper.run(0, 0);
    const done = event(mapper);
    const ms = done.type === "TaskFinished" ? done.mapStatus : null;
    assert.ok(ms, "a MapStatus");
    assert.deepEqual([ms.executor, ms.node], [0, 0], "the file's location names its executor and that executor's node");
    const reducer = new Executor(1, 0, p, 1, 1 << 20, 64, fakePorts(node0));
    let rows = 0;
    for (const part of [0, 1]) {
      reducer.handle({ ...launch(1, part, [{ shuffle: 0, maps: [ms] }], [], 1 + part), executor: 1 }, 1);
      reducer.run(0, 1);
      const r = event(reducer);
      assert.equal(r.type, "TaskFinished");
      if (r.type === "TaskFinished") rows += r.rows?.length ?? 0;
    }
    assert.equal(rows, 2);
    assert.deepEqual(node0.fetches, [], "nothing fetched over the network");
  });

  test("a shuffle file gone with its executor fails the task with FetchFailed, naming the executor and its node", () => {
    const p = plan("select k, count(*) from t group by k");
    const node = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [], network: [], fetches: [] };
    const e = new Executor(0, 0, p, 1, 1 << 20, 64, fakePorts(node));
    const gone = { executor: 3, node: 1, block: 7, bytes: [10, 10], offsets: [0, 1, 2] };
    e.handle(launch(1, 0, [{ shuffle: 0, maps: [gone] }]), 0);
    e.run(0, 0);
    const f = event(e);
    assert.equal(f.type, "TaskFailed");
    if (f.type === "TaskFailed") {
      assert.deepEqual(f.fetchFailed, { shuffle: 0, map: 0, at: { executor: 3, node: 1 } });
      assert.match(f.error, /shuffle 0, map 0 was on executor 3 \(node 1\), which is gone/);
    }
  });

  test("a missing shuffle location fails the task with FetchFailed", () => {
    const p = plan("select k, count(*) from t group by k");
    const node = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [], network: [], fetches: [] };
    const e = new Executor(0, 0, p, 1, 1 << 20, 64, fakePorts(node));
    e.handle(launch(1, 0, [{ shuffle: 0, maps: [null] }]), 0);
    e.run(0, 0);
    const f = event(e);
    assert.equal(f.type, "TaskFailed");
    if (f.type === "TaskFailed") assert.deepEqual(f.fetchFailed, { shuffle: 0, map: 0, at: null });
  });

  test("a broadcast is fetched and built once per executor, and shared by its tasks", async () => {
    const p = plan("select name, count(*) from t join d on t.k = d.k group by name", 1 << 20);
    const probe = p.stages.find((s) => s.broadcasts.length)!;
    const node = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [] as number[], network: [], fetches: [] };
    const e = new Executor(0, 0, p, 1, 1 << 20, 64, fakePorts(node));
    for (const part of [0, 1, 2]) {
      e.handle(launch(probe.id, part, [], probe.broadcasts, part), part);
      await e.prepare(e.slots[0]!);
      e.run(0, part);
      assert.equal(event(e).type, "TaskFinished");
    }
    assert.deepEqual(node.fetched, [probe.broadcasts[0]], "fetched once");
    assert.equal(e.blocks.state().broadcasts[0]!.hits, 2);
    e.handle({ type: "RemoveBroadcast", executor: 0, broadcast: probe.broadcasts[0]! }, 9);
    assert.deepEqual(e.blocks.state().broadcasts, []);
    assert.deepEqual(holding(e, "broadcast"), []);
    assert.equal(node.memory.used, 0);
  });

  test("a task too big for its memory share fails, and leaves nothing behind", async () => {
    // an aggregate too big for its share: the task fails, and its memory is freed
    const p = plan("select v, count(*) from t group by v");
    const node = { blocks: new Map<number, RowBlock>(), memory: account(), disk: account(), fetched: [], network: [], fetches: [] };
    const e = new Executor(0, 0, p, 1, 64, 64, fakePorts(node));
    e.handle(launch(0, 0), 0);
    await e.prepare(e.slots[0]!);
    e.run(0, 0);
    const f = event(e);
    assert.equal(f.type, "TaskFailed");
    if (f.type === "TaskFailed") assert.match(f.error, /^OutOfMemoryError: HashAggregate \(partial\) needs/);
    assert.deepEqual([node.memory.used, node.disk.used], [0, 0]);
    assert.equal(node.blocks.size, 0);
  });
});

test("taskFailure keeps the kind of the last task error, with the driver's message", () => {
  const kinds = [
    [new OutOfMemoryError("m"), OutOfMemoryError], [new OutOfDiskError("d"), OutOfDiskError],
    [new ExtensionError("f failed"), ExtensionError], [new ExecutionError("x"), ExecutionError], [null, ExecutionError],
  ] as const;
  for (const [last, kind] of kinds) {
    const e = taskFailure(last, "the query failed in task 0.0");
    assert.equal(e.constructor, kind, `${last?.name ?? "no error"} gives ${kind.name}`);
    assert.equal(e.message, "the query failed in task 0.0");
    assert.equal(e.cause, last ?? undefined);
  }
  const ext = taskFailure(new ExtensionError("f failed", { line: 3, column: 7 }), "the query failed");
  assert.ok(ext instanceof ExtensionError);
  assert.deepEqual([ext.line, ext.column], [3, 7], "it keeps the extension's line");
  // a bug is thrown as it is
  const bug = new TypeError("oops");
  assert.equal(taskFailure(bug, "the query failed"), bug);
});
