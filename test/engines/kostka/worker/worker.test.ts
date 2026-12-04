// kostka's worker (engines/kostka/worker/worker.ts) on the simulated cluster: one
// worker per node, whose memory share is the node's whole memory, and, on a node of
// 2 cores, a split whose state doesn't fit fails alone: it fails on its own state,
// holds no state after, and what the other splits of the worker wrote stays. It holds
// at most 2 × cores splits, of every pipeline, and asserts it on AddSplits.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { OutOfMemoryError } from "../../../../src/core/errors.ts";
import type { Database } from "../../../../src/api/database.ts";
import type { Execution } from "../../../../src/execution/engine.ts";
import { SimExecution } from "../../../../src/engines/kostka/sim.ts";
import { WorkerNode } from "../../../../src/engines/kostka/worker/worker.ts";
import type { Assigned } from "../../../../src/engines/kostka/protocol.ts";
import { tables } from "../../../helpers/db.ts";

let db: Database;
before(async () => {
  db = await tables({
    f: { columns: [["k", "int"], ["v", "float"], ["s", "string"]], rows: Array.from({ length: 4000 }, (_, i) => [i % 500, i * 0.5, `s${i % 13}`]) },
    d: { columns: [["k", "int"], ["name", "string"]], rows: Array.from({ length: 500 }, (_, i) => [i, `name-${i}`]) },
  }, 250);
});

function kostka(e: Execution): SimExecution {
  assert.ok(e instanceof SimExecution, "a kostka execution");
  return e;
}

const MB = 1024 * 1024;

describe("kostka's worker: one per node", () => {
  test("its memory share is the node's whole memory: on a node of 4 MB and 2 cores, 3 MB of state fits", () => {
    const e = kostka(db.compile("select count(*) from f", { cluster: { nodes: 2, cores: 2, memoryMB: 4 } }).start());
    assert.deepEqual(e.workers.map((w) => w.memory.share), [4 * MB, 4 * MB]);
    const sink = { spillWrite: () => {} };
    e.workers[0]!.memory.hold(sink, "t", "hash", "a hash table", 3 * MB, null, "");
    assert.equal(e.cluster.nodes[0]!.memory.free, 1 * MB, "held in the node's memory");
    assert.throws(() => e.workers[0]!.memory.hold(sink, "u", "hash", "another hash table", 2 * MB, null, "Use more nodes."),
      (err: Error) => err instanceof OutOfMemoryError && /W0 \(on node 0\) ran out of memory: another hash table needs 2\.0 MB, but only 1\.0 MB of its 4\.0 MB are free/.test(err.message));
  });

  test("on a node of 2 cores, a split whose state doesn't fit fails alone, and the query fails with its error", async () => {
    const sql = "select name, sum(v) from f join d on f.k = d.k group by name";
    const e = kostka(db.compile(sql, { cluster: { nodes: 1, cores: 2, memoryMB: 0.01, batchRows: 64 }, settings: { joinStrategy: "shuffle", shufflePartitions: 8 } }).start());
    await assert.rejects(e.run(), OutOfMemoryError);
    // each split that failed ran out of memory for its own state (the simulation runs
    // the worker's splits one after another, so each failure is its split's own)
    const failed = e.units.filter((u) => u.failed);
    assert.ok(failed.length >= 1);
    assert.ok(failed.every((u) => /^OutOfMemoryError: W0 \(on node 0\) ran out of memory: P\d+ /.test(u.failed!)), "each failed on its own state");
    // the splits that ran on the worker before, on both cores, finished
    const done = e.units.filter((u) => u.report);
    assert.ok(done.length > 0 && new Set(done.map((u) => u.thread)).size === 2, "splits finished on both cores");
    // no state is left of the failed splits: what is held is what the finished splits
    // wrote, and the hash tables they cached
    const st = e.workers[0]!.memory.state();
    const held = [...st.memory.items, ...st.disk.items];
    assert.ok(held.some((x) => x.kind === "output"));
    assert.ok(held.every((x) => x.kind === "output" || (x.kind === "hash" && x.label.endsWith("(cached)"))), `only finished splits' pieces and tables are held: ${JSON.stringify(held)}`);
  });

  test("it may hold 2 × cores splits: the simulation gives it the coordinator's limit", () => {
    for (const cores of [1, 2]) {
      const e = kostka(db.compile("select count(*) from f", { cluster: { nodes: 2, cores } }).start());
      assert.deepEqual(e.workers.map((w) => w.maxSplits), [2 * cores, 2 * cores]);
      assert.equal(e.coordinator.settings.queueDepth, 2 * cores);
    }
  });

  test("a worker given one split too many fails its assertion", () => {
    // a worker of its own, which may hold 2 splits, on the node of a compiled query;
    // its splits never run, so its ports are never used
    const e = kostka(db.compile("select count(*) from f", { cluster: { nodes: 1 } }).start());
    const ports = {
      begin: () => assert.fail("no split runs"),
      prefetch: () => assert.fail("no prefetch runs"),
      instrument: (_: unknown, i: never) => i,
      instrumentSource: (_: unknown, i: never) => i,
    };
    const node = e.cluster.nodes[0]!;
    const w = new WorkerNode(0, e.plan, ports, { memory: node.memory, disk: node.diskSpace, blocks: node.blocks }, node.memory.capacity, 2);
    const splits = e.coordinator.state.pipelines[0]!.splits.map((s): Assigned => ({ split: s.split, attempt: 1, pieces: [], inputs: [] }));
    assert.ok(splits.length >= 3, `${splits.length} splits of P0`);
    const add = (xs: Assigned[]) => w.handle({ type: "AddSplits", worker: 0, pipeline: 0, splits: xs, filters: [] }, 0);
    add(splits.slice(0, 2));
    assert.equal(w.held(0), 2);
    assert.throws(() => add(splits.slice(2, 3)), /internal error: W0 got 1 more splits of P0 while it holds 2: more than its limit of 2/);
    assert.equal(w.held(0), 2, "it queued none of them");
    // too many in one AddSplits fails too
    const other = new WorkerNode(0, e.plan, ports, { memory: node.memory, disk: node.diskSpace, blocks: node.blocks }, node.memory.capacity, 2);
    assert.throws(() => other.handle({ type: "AddSplits", worker: 0, pipeline: 0, splits: splits.slice(0, 3), filters: [] }, 0), /got 3 more splits of P0 while it holds 0/);
    // a limit below 1 split, or not a whole number, is refused when the worker is made
    for (const bad of [0, 1.5]) {
      assert.throws(() => new WorkerNode(0, e.plan, ports, { memory: node.memory, disk: node.diskSpace, blocks: node.blocks }, node.memory.capacity, bad),
        new RegExp(`W0 may hold at most ${bad} splits: it must be a whole number, 1 or more`));
    }
  });

  test("a split it ran counts until its end: one too many while it runs fails the assertion, after its end it fits", async () => {
    // 1 node of 1 core: the worker may hold 2 splits; f has 16 data files
    const e = kostka(db.compile("select count(*) from f", { cluster: { nodes: 1, cores: 1, cpu: "model" } }).start());
    while (!e.events.some((x) => x.kind === "process")) await e.step();
    const w = e.workers[0]!;
    const u = e.units[0]!;
    assert.ok(u.start < u.end, "the split takes time");
    // the coordinator gave it 2 splits: one ran (and runs until u.end), one is queued
    assert.equal([...w.queues.values()].reduce((a, q) => a + q.length, 0), 1);
    assert.equal(w.held(u.start), 2, "the queued split and the running one");
    assert.equal(w.held(u.end - 1), 2);
    assert.equal(w.held(u.end), 1, "the split ran has ended");
    const pending = e.coordinator.state.pipelines[0]!.splits.filter((s) => s.now.status === "pending").map((s): Assigned => ({ split: s.split, attempt: 1, pieces: [], inputs: [] }));
    assert.ok(pending.length >= 1);
    const add = (at: number) => w.handle({ type: "AddSplits", worker: 0, pipeline: 0, splits: pending.slice(0, 1), filters: [] }, at);
    assert.throws(() => add(u.end - 1), /internal error: W0 got 1 more splits of P0 while it holds 2: more than its limit of 2/);
    add(u.end);
    assert.equal(w.held(u.end), 2);
  });

  test("splits of two pipelines that arrive at the same time start in the order they were sent", () => {
    const e = kostka(db.compile("select count(*) from f", { cluster: { nodes: 1 } }).start());
    const ports = {
      begin: () => assert.fail("no split runs"),
      prefetch: () => assert.fail("no prefetch runs"),
      instrument: (_: unknown, i: never) => i,
      instrumentSource: (_: unknown, i: never) => i,
    };
    const node = e.cluster.nodes[0]!;
    const w = new WorkerNode(0, e.plan, ports, { memory: node.memory, disk: node.diskSpace, blocks: node.blocks }, node.memory.capacity, 2);
    assert.equal(e.plan.pipelines.length, 2);
    const [a, b] = e.coordinator.state.pipelines[0]!.splits.map((s): Assigned => ({ split: s.split, attempt: 1, pieces: [], inputs: [] }));
    // P1's split first, then P0's, at the same time: P1's queue is made after P0's
    w.handle({ type: "AddSplits", worker: 0, pipeline: 0, splits: [], filters: [] }, 0);
    w.handle({ type: "AddSplits", worker: 0, pipeline: 1, splits: [a!], filters: [] }, 5);
    w.handle({ type: "AddSplits", worker: 0, pipeline: 0, splits: [b!], filters: [] }, 5);
    assert.equal(w.next()?.pipeline.index, 1, "the split sent first");
  });
});
