// The Spark-style engine on the simulated cluster (ADR 0002):
// - criterion 4: no task of a stage starts before every task of its parents (and of
//   the broadcast jobs it reads) has finished, over every SQL-vs-SQLite query;
// - criterion 5: with 1 node and 2 cores at most 2 tasks run at once, and a scan
//   stage of 4 files takes at most 60% of its time with 1 core;
// - criterion 6: a node stopped at 20 evenly spaced steps gives the same rows, with a
//   resubmitted stage (and FetchFailed when a reading stage was running);
// - criterion 7: a hash aggregate bigger than a task's memory fails after 4 attempts;
// - criterion 8: a sort bigger than a task's memory spills and is still right;
// - a broadcast hash table bigger than a node's memory, and shuffle files bigger
//   than its disk, fail the query with OutOfMemoryError and OutOfDiskError.
// - executors per node and slots per executor (nodes-as-machines, task 06): where the
//   executors are, their slots and the default shuffle partitions; a node stopped
//   with 2 executors on it; each task's memory share; more slots than cores.
// The local test tier runs stages as barriers on two queries with a join, on one of
// the configurations (sql-cases.ts), stops a node at one step of revenue per city
// only, and at one step of the query on 2 executors per node.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { OutOfDiskError, OutOfMemoryError } from "../../../src/core/errors.ts";
import type { Value } from "../../../src/core/types.ts";
import type { Database } from "../../../src/api/database.ts";
import type { QueryOptions } from "../../../src/api/query.ts";
import { openDatabase } from "../../../src/node.ts";
import { SparkExecution } from "../../../src/engines/spark/sim.ts";
import { QUERIES as SSB } from "../../../src/loaders/ssb/queries.ts";
import { QUERIES as SAMPLE } from "../../../src/loaders/sample/queries.ts";
import { assertRows } from "../../helpers/compare.ts";
import { sqliteCopy, tables } from "../../helpers/db.ts";
import { LOCAL_SPARK_CONFIGS, SORTED, SPARK_CONFIGS, UNSORTED, sqlCaseTables } from "../../helpers/sql-cases.ts";
import { stepsToDone } from "../../helpers/steps.ts";
import { pick } from "../../helpers/tier.ts";

function spark(db: Database, sql: string, o: QueryOptions = {}): SparkExecution {
  const e = db.compile(sql, { ...o, engine: "spark" }).start();
  assert.ok(e instanceof SparkExecution, "a Spark-style execution");
  return e;
}

let sampleDb: Promise<Database> | undefined;
/** The sample's users and orders, generated once for this file (it takes about half a
 * second): the tests that use it only run queries over them, and change no table. */
const sample = (): Promise<Database> => (sampleDb ??= (async () => {
  const db = openDatabase();
  await db.loadSample();
  return db;
})());

const key = (rows: readonly unknown[][]) => rows.map((r) => JSON.stringify(r)).sort().join("\n");

/** The most spans that overlap in time. */
function overlapOf(spans: readonly { start_ms: number; end_ms: number }[]): number {
  const ev = spans.flatMap((u) => [[u.start_ms, 1], [u.end_ms, -1]] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0, most = 0;
  for (const [, d] of ev) most = Math.max(most, (now += d));
  return most;
}
type Unit = { stage: number; start_ms: number; end_ms: number; node: number; thread: number; failed: string | null; seq: number };

describe("Spark-style: stages are barriers", () => {
  const configs = pick(SPARK_CONFIGS, LOCAL_SPARK_CONFIGS);
  let db: Database;
  before(async () => {
    db = await sqlCaseTables();
  });

  test("no task of a stage starts before every task of its parents has finished", async () => {
    // the local tier runs two queries: the join of three tables, the one with the most
    // stages (7), and the cross join, the only one with a broadcast job on the local
    // configuration (sql-vs-sqlite runs every query there)
    const queries = pick([...SORTED, ...UNSORTED], (sql) => /, orders o, | cross join /.test(sql));
    let checked = 0, runs = 0, broadcasts = 0;
    for (const sql of queries) {
      for (const o of configs) {
        runs++;
        const e = spark(db, sql, o);
        await e.run();
        const units = e.state().units as unknown as Unit[];
        for (const s of e.stages.stages) {
          const mine = units.filter((u) => u.stage === s.id);
          // the stages it reads: its parents, and the stages of the broadcast jobs it reads
          const before = [...s.parents, ...s.broadcasts.flatMap((b) => e.stages.job(e.stages.maker.get(b)!).stages)];
          const theirs = units.filter((u) => before.includes(u.stage));
          if (!mine.length || !theirs.length) continue;
          const first = Math.min(...mine.map((u) => u.start_ms)), last = Math.max(...theirs.map((u) => u.end_ms));
          assert.ok(first >= last, `${sql} ${JSON.stringify(o)}: stage ${s.id} started at ${first} ms, before stage(s) ${before.join(", ")} ended at ${last} ms`);
          checked++;
          if (s.broadcasts.length) broadcasts++;
        }
      }
    }
    assert.equal(runs, queries.length * configs.length, "every query picked on every configuration picked");
    assert.ok(broadcasts > 0, "a stage that reads a broadcast job was checked");
    // the check is not empty: a run checks more than one stage on average (660 stages
    // in 405 runs in the full tier)
    assert.ok(checked > runs, `checked ${checked} stages in ${runs} runs`);
  });
});

describe("Spark-style: slots and cores", () => {
  let db: Database;
  before(async () => {
    db = await tables({ t: { columns: [["k", "int"], ["v", "float"]], rows: Array.from({ length: 4000 }, (_, i) => [i % 50, i * 0.5]) } }, 1000);
  });

  const overlap = overlapOf;

  test("1 node, 2 cores: at most 2 tasks at once, one per slot; the scan stage takes at most 60% of its time with 1 core", async () => {
    const sql = "select k, count(*), sum(v) from t group by k";
    const time = async (cores: number) => {
      const e = spark(db, sql, { cluster: { nodes: 1, cores, io: "none", cpu: "model" } });
      await e.run();
      const units = e.state().units as unknown as Unit[];
      const scan = e.stages.stages.find((s) => s.scans.length)!;
      assert.equal(scan.partitions, 4, "4 files");
      const mine = units.filter((u) => u.stage === scan.id);
      assert.equal(overlap(units), cores === 1 ? 1 : 2);
      assert.deepEqual([...new Set(units.map((u) => u.thread))].sort(), cores === 1 ? [0] : [0, 1], "slot i runs on thread i");
      return Math.max(...mine.map((u) => u.end_ms)) - Math.min(...mine.map((u) => u.start_ms));
    };
    const one = await time(1), two = await time(2);
    assert.ok(two <= 0.6 * one, `2 cores: ${two} ms, 1 core: ${one} ms`);
  });

  test("tasks on one node wait for its network", async () => {
    const e = spark(db, "select k, count(*) from t group by k", { cluster: { nodes: 1, cores: 2, io: "slow", cpu: "model" } });
    await e.run();
    const units = e.state().units as unknown as { segments: [string, number, number][] }[];
    assert.ok(units.some((u) => u.segments.some(([k]) => k === "wait:network")), "a wait segment");
  });
});

describe("Spark-style: recovery", () => {
  const cases: [string, () => Promise<Database>, string][] = [
    ["SSB Q2.1", async () => { const db = openDatabase(); await db.loadSsb(0.01); return db; }, SSB.find((q) => q.id === "ssb2.1")!.sql],
    ["revenue per city", sample, SAMPLE.find((q) => q.id === "s1")!.sql],
  ];
  let fetchFailures = 0;

  /** At the stop: did node `n` hold a shuffle output that a stage not done yet still
   * needs (so a stage is resubmitted), and is a stage that reads it running with a
   * partition left to run that reads a non-empty part of it (so it fails a fetch)? */
  function needs(e: SparkExecution, n: number): { resubmit: boolean; fetch: boolean } {
    const d = e.driver;
    let resubmit = false, fetch = false;
    for (const sh of e.plan.shuffles) {
      const lost = d.tracker.at(sh.shuffle, e.events.length - 1).filter((o) => o && o.state === "available" && o.status.node === n);
      if (!lost.length) continue;
      for (const r of e.stages.stages.filter((s) => s.reads.includes(sh.shuffle))) {
        const rs = d.stage(r.id);
        if (rs.status.now === "done") continue;
        if (rs.status.now !== "running") {
          resubmit = true;
          continue;
        }
        // A task that ran already read its input, even if its TaskFinished is on the way.
        const ran = new Set(e.units.filter((u) => !u.failed).map((u) => u.tid));
        const left = Array.from({ length: r.partitions }, (_, p) => p).filter((p) =>
          !d.tasks.some((t) => t.stage === r.id && t.partition === p && (t.status.now === "success" || ran.has(t.tid))));
        if (left.some((p) => lost.some((o) => (o!.status.bytes[p] ?? 0) > 0))) resubmit = fetch = true;
      }
    }
    return { resubmit, fetch };
  }

  // the local tier runs revenue per city only, and stops at one of its steps, where
  // a stage is resubmitted and a fetch fails
  for (const [name, load, sql] of pick(cases, [1])) {
    test(`a node stopped at each of 20 steps: the same rows (${name}, 3 nodes)`, async () => {
      const db = await load();
      const o: QueryOptions = { cluster: { nodes: 3, cpu: "model" } };
      const clean = spark(db, sql, o);
      // 20 steps evenly spaced over the run's events, and of them the ones before
      // the query is done
      const done = await stepsToDone(clean);
      const want = clean.result();
      const steps = clean.events.length;
      const stops = pick(Array.from({ length: 20 }, (_, i) => i).filter((i) => Math.floor((i * steps) / 20) < done), [3]);
      let resubmitted = 0, tried = 0;
      for (const i of stops) {
        const at = Math.floor((i * steps) / 20);
        const n = i % 3;
        const e = spark(db, sql, o);
        for (let k = 0; k < at; k++) await e.step();
        assert.ok(!e.done, `running after ${at} steps`);
        tried++;
        const need = needs(e, n);
        e.stopNode(n);
        const got = await e.run();
        assert.equal(key(got), key(want), `stopped node ${n} after ${at} steps`);
        const kinds = e.events.map((x) => x.kind);
        const gone = e.events.find((x) => x.kind === "ExecutorLost")!.seq;
        const units = e.state().units as unknown as Unit[];
        assert.ok(!units.some((u) => u.node === n && u.seq > gone), "nothing ran on the gone node after");
        if (need.resubmit) {
          assert.ok(e.events.some((x) => x.kind === "StageResubmitted" && /as attempt 1,/.test(x.text)), `stopped node ${n} after ${at} steps: a stage resubmitted as attempt 1`);
          resubmitted++;
        }
        if (need.fetch) assert.ok(kinds.includes("FetchFailed"), `stopped node ${n} after ${at} steps: FetchFailed`);
        if (kinds.includes("FetchFailed")) fetchFailures++;
      }
      assert.equal(tried, stops.length, "stopped at every step picked");
      assert.ok(resubmitted > 0, "some stop lost shuffle files a later stage needed");
    });
  }

  test("FetchFailed happened in some of those runs", () => {
    assert.ok(fetchFailures > 0, `${fetchFailures} runs with FetchFailed`);
  });

  test("every node stopped fails the query", async () => {
    const db = await cases[1]![1]();
    const e = spark(db, cases[1]![2], { cluster: { nodes: 2 } });
    for (let i = 0; i < 6; i++) await e.step();
    e.stopNode(0);
    assert.throws(() => e.stopNode(0), /gone already/);
    e.stopNode(1);
    await assert.rejects(e.run(), /every node is gone: no executor can run stage \d+/);
    assert.equal(e.events.at(-1)!.kind, "SQLExecutionFailed");
  });

  test("stopNode on a node that does not exist names it and the nodes there are", async () => {
    const db = await cases[1]![1]();
    const e = spark(db, cases[1]![2], { cluster: { nodes: 2 } });
    assert.throws(() => e.stopNode(5), (err: Error) => err instanceof RangeError && err.message === "there is no node 5; the cluster has nodes 0 to 1");
  });
});

describe("Spark-style: executors on nodes", () => {
  test("state().executors: each executor with the node it is on and its slots, and lost with its node", async () => {
    const db = await sample();
    const e = spark(db, SAMPLE.find((q) => q.id === "s1")!.sql, { cluster: { nodes: 2, cores: 3 } });
    for (let i = 0; i < 4; i++) await e.step();
    const before = e.state() as any;
    assert.deepEqual(before.executors.map((x: any) => [x.executor, x.node, x.slots.length, x.status]), [[0, 0, 3, "up"], [1, 1, 3, "up"]]);
    e.stopNode(1);
    const after = e.state() as any;
    assert.deepEqual(after.executors.map((x: any) => x.status), ["up", "gone"]);
    assert.equal(after.nodes[1].status, "gone");
  });
});

describe("Spark-style: executors per node and slots per executor", () => {
  let db: Database;
  let sqlite: DatabaseSync;
  const sql = "select k, count(*), sum(v) from t join d on t.k = d.id group by k";
  before(async () => {
    db = await tables({
      t: { columns: [["k", "int"], ["v", "float"]], rows: Array.from({ length: 3000 }, (_, i) => [i % 40, (i * 37) % 101]) },
      d: { columns: [["id", "int"], ["name", "string"]], rows: Array.from({ length: 40 }, (_, i) => [i, `d-${i}`]) },
    }, 500);
    sqlite = await sqliteCopy(db);
  });
  const want = () => sqlite.prepare(sql).all().map((r) => Object.values(r as object)) as Value[][];
  const o = (cluster: QueryOptions["cluster"], settings: Record<string, unknown> = {}): QueryOptions =>
    ({ cluster: { cpu: "model", ...cluster }, settings: { broadcastThreshold: -1, ...settings } });

  test("executorsPerNode 2 and slotsPerExecutor 3 on 2 nodes of 2 cores: 4 executors of 3 slots, on nodes 0, 1, 0, 1; 24 shuffle partitions", async () => {
    const e = spark(db, sql, o({ nodes: 2, cores: 2 }, { executorsPerNode: 2, slotsPerExecutor: 3 }));
    const rows = await e.run();
    const st = e.state() as any;
    assert.deepEqual(st.executors.map((x: any) => [x.executor, x.node, x.slots.length]), [[0, 0, 3], [1, 1, 3], [2, 0, 3], [3, 1, 3]]);
    // each slot is a thread of its executor's node: 6 on each node
    assert.deepEqual(st.executors.map((x: any) => x.threads), [[0, 1, 2], [0, 1, 2], [3, 4, 5], [3, 4, 5]]);
    assert.deepEqual(st.nodes.map((n: any) => n.threads.length), [6, 6]);
    assert.equal(st.settings.executors, 4);
    assert.equal(st.settings.slots_per_executor, 3);
    // "auto": 2 per slot, and there are 4 × 3 = 12 slots
    assert.equal(e.plan.settings.shufflePartitions, 24);
    assert.ok(e.stages.stages.some((s) => s.reads.length && s.partitions === 24), "a stage of 24 tasks reads a shuffle");
    assert.deepEqual(new Set(st.units.map((u: any) => u.executor)), new Set([0, 1, 2, 3]), "every executor ran tasks");
    assert.ok(st.units.every((u: any) => u.node === u.executor % 2), "a task runs on its executor's node");
    const lane = (u: any) => st.executors[u.executor].threads[u.slot];
    assert.ok(st.units.every((u: any) => u.thread === lane(u)), "a task runs on its slot's thread");
    assert.equal(key(rows), key(want()), "4 executors of 3 slots: SQLite's rows");
  });

  test("the defaults on 2 nodes of 4 cores: 2 executors of 4 slots, 16 shuffle partitions", async () => {
    const e = spark(db, sql, o({ nodes: 2, cores: 4 }));
    const rows = await e.run();
    const st = e.state() as any;
    assert.deepEqual(st.executors.map((x: any) => [x.executor, x.node, x.slots.length]), [[0, 0, 4], [1, 1, 4]]);
    assert.deepEqual([st.settings.executorsPerNode, st.settings.slotsPerExecutor, st.settings.slots_per_executor], [1, "auto", 4]);
    assert.equal(e.plan.settings.shufflePartitions, 16);
    assert.equal(key(rows), key(want()), "the defaults: SQLite's rows");
  });

  test("a node stopped with 2 executors on it, at any of many steps: an ExecutorLost for each, and the same rows", async () => {
    const opts = o({ nodes: 2, cores: 1 }, { executorsPerNode: 2, slotsPerExecutor: 2 });
    const clean = spark(db, sql, opts);
    // about 24 steps evenly spaced over the run's events, before the query is done;
    // the local tier stops at one of them
    const done = await stepsToDone(clean);
    const rows = key(clean.result());
    assert.equal(rows, key(want()));
    const steps = clean.events.length;
    const stride = Math.max(1, Math.floor(steps / 24));
    const every = Array.from({ length: Math.ceil(done / stride) }, (_, i) => i * stride);
    assert.ok(every.length >= 10, `${every.length} steps to stop at`);
    const stops = pick(every, [4]);
    let tried = 0, resubmitted = 0;
    for (const at of stops) {
      const e = spark(db, sql, opts);
      for (let k = 0; k < at; k++) await e.step();
      assert.ok(!e.done, `running after ${at} steps`);
      const n = (at / stride) % 2;
      e.stopNode(n);
      const lost = e.events.flatMap((x) => x.messages).filter((m) => m.type === "ExecutorLost").map((m) => m.text);
      assert.deepEqual(lost, [`ExecutorLost: executor ${n}`, `ExecutorLost: executor ${n + 2}`], `stopped node ${n} after ${at} steps: an ExecutorLost for each of its executors`);
      assert.equal(e.events.filter((x) => x.kind === "ExecutorLost").length, 2);
      assert.equal(key(await e.run()), rows, `stopped node ${n} after ${at} steps`);
      const st = e.state() as any;
      assert.deepEqual(st.executors.map((x: any) => x.status), [0, 1, 2, 3].map((x) => (x % 2 === n ? "gone" : "up")));
      const first = e.events.find((x) => x.kind === "ExecutorLost")!.seq;
      assert.ok(!st.units.some((u: any) => u.node === n && u.seq > first), "nothing ran on the node once it was gone");
      if (e.events.some((x) => x.kind === "StageResubmitted")) resubmitted++;
      tried++;
    }
    assert.equal(tried, stops.length, "stopped at every step picked");
    assert.ok(resubmitted > 0, "some stop lost shuffle files a later stage needed");
  });

  test("a node of 4 MB with 2 executors of 4 slots: an executor may hold 2 MB, a task 0.5 MB; more fails, naming executors and slots", async () => {
    const big = await tables({ t: { columns: [["id", "int"], ["v", "float"]], rows: Array.from({ length: 20000 }, (_, i) => [i, i % 7]) } }, 20000);
    const e = spark(big, "select id, count(*) from t group by id", { cluster: { nodes: 1, cores: 2, memoryMB: 4, cpu: "model" }, settings: { executorsPerNode: 2, slotsPerExecutor: 4 } });
    assert.deepEqual(e.executors.map((x) => x.memory.share), [2 * 1024 * 1024, 2 * 1024 * 1024], "node memory / executors on it");
    assert.deepEqual(e.executors.map((x) => x.memoryShare), [512 * 1024, 512 * 1024], "an executor's share / its slots");
    const st = e.state() as any;
    assert.deepEqual([st.settings.executor_memory, st.settings.memory_share], [2 * 1024 * 1024, 512 * 1024]);
    await assert.rejects(e.run(), (err: Error) => {
      assert.ok(err instanceof OutOfMemoryError, `${err.name}: ${err.message}`);
      assert.match(err.message, /a task may hold 512 KB \(node memory \/ executors per node \/ slots per executor\)/);
      assert.match(err.message, /use fewer executors per node or fewer slots per executor/);
      assert.doesNotMatch(err.message, /cores/);
      return true;
    });
    // the same query with one executor of 4 slots: a task may hold 1 MB, and it fits
    const one = spark(big, "select id, count(*) from t group by id", { cluster: { nodes: 1, cores: 2, memoryMB: 4, cpu: "model" }, settings: { executorsPerNode: 1, slotsPerExecutor: 4 } });
    assert.equal(one.executors[0]!.memoryShare, 1024 * 1024);
    assert.equal((await one.run()).length, 20000);
  });

  test("6 slots on a node of 2 cores: tasks wait for a core, at most 2 do CPU work at once, and the result is the same", async () => {
    const e = spark(db, sql, o({ nodes: 1, cores: 2, io: "none" }, { slotsPerExecutor: 6 }));
    const rows = await e.run();
    const units = e.state().units as unknown as { segments: [string, number, number][]; start_ms: number; end_ms: number }[];
    assert.ok(units.some((u) => u.segments.some(([k]) => k === "wait:cpu")), "a wait:cpu segment");
    const cpu = units.flatMap((u) => u.segments.filter(([k]) => k === "cpu").map(([, a, b]) => ({ start_ms: a, end_ms: b })));
    assert.ok(overlapOf(cpu) <= 2, `at most 2 tasks' CPU work at once, saw ${overlapOf(cpu)}`);
    assert.ok(overlapOf(units) > 2, "more than 2 tasks ran at once");
    assert.equal(key(rows), key(want()), "6 slots on 2 cores: SQLite's rows");
    assert.equal(key(rows), key(await spark(db, sql, o({ nodes: 1, cores: 2, io: "none" })).run()));
  });
});

describe("Spark-style: memory", () => {
  let db: Database;
  let sqlite: DatabaseSync;
  before(async () => {
    db = await tables({ t: { columns: [["id", "int"], ["s", "string"], ["v", "float"]], rows: Array.from({ length: 20000 }, (_, i) => [i, `name-${i % 977}`, (i * 7919) % 10007]) } }, 8192);
    sqlite = await sqliteCopy(db);
  });

  test("a hash aggregate bigger than a task's memory (memory / slots) fails after 4 attempts of the same task", async () => {
    const e = spark(db, "select id, count(*) from t group by id", { cluster: { nodes: 1, cores: 2, memoryMB: 0.25, cpu: "model" } });
    await assert.rejects(e.run(), (err: Error) => {
      assert.ok(err instanceof OutOfMemoryError, `${err.name}: ${err.message}`);
      assert.match(err.message, /Task (\d+) in stage (\d+)\.0 failed 4 times; most recent failure: lost task \1\.3 in stage \2\.0 \(TID \d+\)/);
      assert.match(err.message, /more memory, use fewer executors per node or fewer slots per executor, or use more shuffle partitions/);
      return true;
    });
    const failed = e.state().tasks as unknown as { stage: number; partition: number; attempt: number; status: string }[];
    const bad = failed.filter((t) => t.status === "failed");
    const first = bad[0]!;
    assert.deepEqual(bad.filter((t) => t.stage === first.stage && t.partition === first.partition).map((t) => t.attempt), [0, 1, 2, 3]);
  });

  test("a broadcast hash table bigger than a node's memory fails the query, saying to lower broadcastThreshold", async () => {
    const e = spark(db, "select count(*) from t a join t b on a.id = b.id", { settings: { broadcastThreshold: 1 << 30 }, cluster: { nodes: 1, cores: 1, memoryMB: 0.25, cpu: "model" } });
    assert.ok((e.state().ops as unknown as { name: string }[]).some((o) => o.name === "BroadcastHashJoin"), "the join is broadcast");
    await assert.rejects(e.run(), (err: Error) => {
      assert.ok(err instanceof OutOfMemoryError, `${err.name}: ${err.message}`);
      assert.match(err.message, /failed 4 times/);
      assert.match(err.message, /lower broadcastThreshold/);
      return true;
    });
  });

  test("shuffle files bigger than a node's disk fail the query with OutOfDiskError, after maxTaskFailures attempts", async () => {
    const e = spark(db, "select id, s, v from t order by v", { settings: { maxTaskFailures: 2 }, cluster: { nodes: 1, cores: 1, memoryMB: 64, diskMB: 0.05, cpu: "model" } });
    await assert.rejects(e.run(), (err: Error) => {
      assert.ok(err instanceof OutOfDiskError, `${err.name}: ${err.message}`);
      assert.match(err.message, /failed 2 times; most recent failure: .*ran out of disk/);
      return true;
    });
  });

  test("a sort bigger than a task's memory spills, and returns SQLite's rows", async () => {
    const sql = "select id, s, v from t order by v, id";
    const e = spark(db, sql, { cluster: { nodes: 2, cores: 2, memoryMB: 0.5, cpu: "model" } });
    const rows = await e.run();
    const want = sqlite.prepare(sql).all().map((r) => Object.values(r as object)) as Value[][];
    assertRows(rows, want, "spilled sort");
    const tasks = e.state().tasks as unknown as { spill_bytes: number }[];
    assert.ok(tasks.some((t) => t.spill_bytes > 0), "a task spilled");
  });
});

describe("Spark-style: Wave and Finish", () => {
  let db: Database;
  before(async () => {
    db = await sample();
  });
  const sql = () => SAMPLE.find((q) => q.id === "s1")?.sql ?? "";
  const cluster = { nodes: 2, cores: 2, cpu: "model" } as const;

  test("a wave runs at least one task, and at most one per core", async () => {
    const e = spark(db, sql(), { cluster });
    let waves = 0;
    while (!e.done) {
      const before = e.state().units as unknown as Unit[];
      const ran = await e.wave();
      const units = (e.state().units as unknown as Unit[]).slice(before.length);
      assert.equal(units.length, ran, "wave() returns the tasks it ran");
      if (e.done && ran === 0) break;
      assert.ok(ran >= 1, `wave ${waves} ran a task`);
      const cores = units.map((u) => `${u.node}:${u.thread}`);
      assert.equal(new Set(cores).size, cores.length, `wave ${waves}: one task per slot at most (${cores.join(", ")})`);
      assert.ok(ran <= cluster.nodes * cluster.cores);
      waves++;
    }
    assert.ok(waves > 1, `${waves} waves`);
  });

  test("Finish runs until every stage that was running is done", async () => {
    const e = spark(db, sql(), { cluster });
    let checked = 0;
    while (!e.done) {
      await e.step();
      const running = e.driver.stages.filter((s) => s.status.now === "running").map((s) => s.stage.id);
      if (!running.length) continue;
      await e.runConcurrent();
      for (const id of running) assert.equal(e.driver.stages[id]?.status.now, "done", `stage ${id} is done after Finish`);
      checked++;
    }
    assert.ok(checked >= 2, `Finish checked ${checked} times`);
  });
});
