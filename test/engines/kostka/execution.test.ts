// kostka's execution on the simulated cluster: the coordinator's protocol, splits and
// partition owners, limits, memory and disk, recovery from a worker or a node stopped
// at many steps (every third or fourth step before the query is done; the local test
// tier stops at one of them), one worker per node running a split per core, the
// coordinator's limit of 2 × cores splits per worker, of every pipeline together,
// and prefetch: a queued split's input read while other splits compute, and a piece
// prefetched, or not, before its node stops.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { OutOfDiskError, OutOfMemoryError, ExecutionError } from "../../../src/core/errors.ts";
import type { Database } from "../../../src/api/database.ts";
import type { QueryOptions } from "../../../src/api/query.ts";
import type { ExecEvent, Execution } from "../../../src/execution/engine.ts";
import { SimExecution } from "../../../src/engines/kostka/sim.ts";
import type { Work } from "../../../src/engines/kostka/worker/worker.ts";
import { sqliteCopy, tables } from "../../helpers/db.ts";
import { stepsToDone } from "../../helpers/steps.ts";
import { full, pick } from "../../helpers/tier.ts";
import { openDatabase } from "../../../src/node.ts";
import { QUERIES as TPCDS } from "../../../src/loaders/tpcds/queries.ts";

let db: Database;
before(async () => {
  db = await tables({
    f: { columns: [["k", "int"], ["v", "float"], ["s", "string"]], rows: Array.from({ length: 4000 }, (_, i) => [i % 500, i * 0.5, `s${i % 13}`]) },
    d: { columns: [["k", "int"], ["name", "string"]], rows: Array.from({ length: 500 }, (_, i) => [i, `name-${i}`]) },
    // small tables of one file each
    s1: { columns: [["k", "int"], ["a", "string"]], rows: Array.from({ length: 100 }, (_, i) => [i, `a${i}`]) },
    s2: { columns: [["k", "int"], ["b", "string"]], rows: Array.from({ length: 100 }, (_, i) => [i * 2, `b${i}`]) },
    s3: { columns: [["k", "int"], ["c", "string"]], rows: Array.from({ length: 100 }, (_, i) => [i * 3, `c${i}`]) },
    // one key holds most rows
    skew: { columns: [["k", "int"], ["v", "int"]], rows: Array.from({ length: 3000 }, (_, i) => [i % 3 ? 7 : i % 40, i]) },
  }, 250);
});

async function run(sql: string, o: QueryOptions = {}) {
  const q = db.compile(sql, o);
  const execution = kostka(q.start());
  const rows = await execution.run();
  return { rows, state: execution.state() as any, physical: execution.plan, execution };
}

/** kostka's execution, with its physical plan: the Database gives the shared Execution. */
function kostka(e: Execution): SimExecution {
  assert.ok(e instanceof SimExecution, "a kostka execution");
  return e;
}

/** Every message of the run, in order, with the step it belongs to. */
const messages = (ev: readonly ExecEvent[]) => ev.flatMap((e) => e.messages.map((m) => ({ ...m, step: e.seq, kind: e.kind })));

const W = (m: { to: string; from: string }, dir: "to" | "from") => Number(m[dir].slice(1));

const joinOpts = { cluster: { nodes: 2, batchRows: 64, splitRows: 300 }, planner: { joinStrategy: "shuffle" as const, shufflePartitions: 4 } };
const joinSql = "select name, sum(v) from f join d on f.k = d.k group by name";
const key = (rows: readonly unknown[][]) => rows.map((r) => JSON.stringify(r)).sort().join("\n");

describe("execution: a coordinator and workers", () => {
  test("one split per data file, spread over every worker: there are no tasks", async () => {
    const { state } = await run("select s, count(*) from f group by s", { cluster: { nodes: 3 } });
    const scan = state.pipelines[0];
    assert.equal(scan.splits.total, 16);
    const files = state.splits.filter((s: any) => s.pipeline === 0);
    assert.ok(files.every((s: any) => s.kind === "file" && s.status === "done" && s.attempt === 1));
    assert.equal(new Set(files.map((s: any) => s.worker)).size, 3);
    assert.equal(state.tasks, undefined);
    assert.ok(state.pipelines.every((p: any) => p.status === "done" && p.completions === 1));
  });

  test("independent file splits go to the least loaded workers, not all to the first", async () => {
    const { execution, physical } = await run("select count(*) from f join s1 on f.k = s1.k join s2 on f.k = s2.k join s3 on f.k = s3.k",
      { cluster: { nodes: 8 }, planner: { joinStrategy: "broadcast" } });
    const builds = physical.pipelines.filter((p: any) => p.source.reading().kind === "files" && p.source.reading().files.length === 1).map((p: any) => p.index);
    assert.equal(builds.length, 3);
    const first = execution.events.filter((e) => e.kind === "assign" && builds.includes(e.refs.pipeline!));
    assert.equal(new Set(first.map((e) => e.node)).size, 3, first.map((e) => `P${e.refs.pipeline}→W${e.node}`).join(" "));
  });

  test("the protocol: AddSplits (at most 2 × cores splits per worker, of every pipeline), SplitDone, ReleaseBuffer", async () => {
    const { execution, state, rows } = await run(joinSql, joinOpts);
    assert.equal(rows.length, 500);
    const ms = messages(execution.events);
    // the splits each worker holds (given, not reported done): at most 2 of every
    // pipeline together, on nodes of 1 core (here P1 waits for P0's runtime filter
    // keys, so no two pipelines run at once; the coordinator's tests and X1 show the
    // limit across pipelines)
    const held = new Map<number, Set<number>>();
    const given = new Map<number, number>();
    let filled = 0;
    for (const [i, m] of ms.entries()) {
      if (m.type === "AddSplits") {
        const ids = [...m.text.matchAll(/split (\d+)/g)].map((x) => Number(x[1]));
        const w = held.get(W(m, "to")) ?? new Set<number>();
        for (const id of ids) w.add(id);
        held.set(W(m, "to"), w);
        assert.ok(w.size <= 2, `W${W(m, "to")} holds ${w.size} splits`);
        if (w.size === 2) filled++;
        for (const id of ids) given.set(id, i);
      }
      // a SplitDone shows twice: sent, in its process step, and handled, in its split_done step
      if (m.type === "SplitDone" && m.kind === "split_done") {
        const id = Number(/split (\d+)/.exec(m.text)![1]);
        assert.ok(held.get(W(m, "from"))!.delete(id), `split ${id} was held by W${W(m, "from")}`);
        assert.ok(given.get(id)! < i, `split ${id} was given out before it was done`);
      }
    }
    assert.ok([...held.values()].every((w) => w.size === 0));
    assert.ok(filled > 0, "a worker was full");
    // one SplitDone per split, and every buffer is released in the end
    assert.equal(ms.filter((m) => m.type === "SplitDone" && m.kind === "split_done").length, state.splits.length);
    assert.equal(ms.filter((m) => m.type === "SplitDone" && m.kind === "process").length, state.splits.length);
    assert.equal(ms.filter((m) => m.type === "ReleaseBuffer").length, state.buffers.length * 2);
    // only the coordinator sends commands; only workers send events
    assert.ok(ms.every((m) => (m.dir === "command") === (m.from === "coordinator")));
    for (const t of ["NoMoreSplits", "CreateTask", "TaskFinished", "SplitsCreated"]) assert.ok(!ms.some((m) => m.type === t), t);
    const kinds = new Set(execution.events.map((e) => e.kind));
    for (const k of ["start", "plan", "assign", "process", "split_done", "pipeline_done", "done"]) assert.ok(kinds.has(k as never), k);
  });

  test("outputs: the coordinator cuts splits from them; each partition has one owner", async () => {
    const { state } = await run(joinSql, joinOpts);
    const probe = state.pipelines.find((p: any) => p.label.includes("HashProbe"));
    const probeSide = state.buffers.find((b: any) => b.label === "probe side");
    const buildSide = state.buffers.find((b: any) => b.label === "build side");
    assert.equal(probeSide.partitioning, buildSide.partitioning, "co-partitioned");
    const splits = state.splits.filter((s: any) => s.pipeline === probe.index);
    assert.ok(splits.some((s: any) => s.parts > 1), "some partition is cut into several splits");
    // every output is read by exactly one split, of its own partition
    const read = splits.flatMap((s: any) => s.reads.map(([split, part]: number[]) => { assert.equal(part, s.partition); return `${split}:${part}`; }));
    assert.deepEqual([...read].sort(), probeSide.outputs.map((o: any) => `${o.split}:${o.partition}`).sort());
    assert.ok(splits.every((s: any) => s.rows <= 300 || s.reads.length === 1));
    for (let part = 0; part < 4; part++) {
      const workers = new Set(splits.filter((s: any) => s.partition === part).map((s: any) => s.worker));
      assert.deepEqual([...workers], [probe.owners[part]], `partition ${part} runs on its owner only`);
    }
    assert.ok(probeSide.outputs.every((o: any) => o.status === "released"));
    // an aggregate's merge reads whole partitions: one split each
    const merge = state.pipelines.find((p: any) => p.label.startsWith("MergeAggregate"));
    const ms = state.splits.filter((s: any) => s.pipeline === merge.index);
    assert.equal(new Set(ms.map((s: any) => s.partition)).size, ms.length);
  });

  test("an idle worker gets a partition that has not started on its owner", async () => {
    const o = { cluster: { nodes: 2, cpu: "model" as const, io: "none" as const, batchRows: 64, splitRows: 100 }, planner: { shufflePartitions: 8, joinStrategy: "shuffle" as const } };
    const { state, rows, execution } = await run("select s.k, count(*) from skew s join d on s.k = d.k group by s.k", o);
    assert.equal(rows.length, 40);
    const moves = execution.events.filter((e) => /partition #\d+ has not started on its owner/.test(e.text));
    assert.ok(moves.length > 0, "a partition moved");
    for (const m of moves) {
      const part = Number(/partition #(\d+) has not/.exec(m.text)![1]);
      const ran = state.splits.filter((s: any) => s.pipeline === m.refs.pipeline && s.partition === part);
      const to = Number(/it moves to W(\d+)/.exec(m.text)![1]);
      assert.ok(ran.length && ran.every((s: any) => s.worker === to), "it ran where it moved");
      assert.equal(state.pipelines[m.refs.pipeline!].owners[part], to);
    }
  });

  test("a whole-buffer read is one split: merging sorted runs", async () => {
    const { state, rows } = await run("select k, v from f order by v desc limit 3", { cluster: { nodes: 3 } });
    assert.deepEqual(rows.map((r) => r[1]), [1999.5, 1999, 1998.5]);
    const merge = state.pipelines.find((p: any) => p.label.startsWith("MergeTopN"));
    assert.ok(merge.whole);
    assert.equal(merge.splits.total, 1);
  });

  test("a limit has two phases: a gather buffer that says when it has enough", async () => {
    const { state, rows, execution } = await run("select k from f limit 5", { cluster: { nodes: 3 } });
    assert.equal(rows.length, 5);
    const gather = state.buffers.find((b: any) => b.enough === 5);
    assert.ok(gather, "a gather buffer for the limit");
    assert.equal(gather.partitions, 1);
    assert.ok(execution.events.some((e) => e.kind === "enough"));
    assert.ok(state.pipelines[0].splits.skipped >= 5, JSON.stringify(state.pipelines[0].splits));
    const last = state.pipelines[gather.consumers[0]];
    assert.ok(last.whole && last.label.includes("Limit"));
  });

  test("once the gather holds enough, no split never sent is sent: the SplitDone that makes it enough skips them before it refills the worker", async () => {
    // 2 nodes of 2 cores, each worker holding 4 file splits of 30 rows each: the
    // first SplitDone makes the gather hold the 30 rows the Limit needs
    const e = kostka(db.compile("select k, v from f where v > 100 limit 30", { cluster: { nodes: 2, cores: 2, cpu: "model" } }).start());
    await e.run();
    const scan = e.plan.pipelines.find((p) => p.sink.writes()?.enough != null);
    const enough = scan?.sink.writes()?.enough;
    assert.ok(scan && enough, "the scan writes the Limit's gather");
    let rows = 0, checked = 0;
    for (const step of e.events) {
      const sent = e.messagesAt(step.seq);
      // the rows of the SplitDones the coordinator took (a split's own step sends one)
      for (const { dir, message: m } of sent) if (step.kind !== "process" && dir === "event" && m.type === "SplitDone" && m.pipeline === scan.index) rows += m.pieces.reduce((a, p) => a + p.rows, 0);
      if (rows < enough) continue;
      checked++;
      for (const { dir, message: m } of sent) {
        if (dir === "command" && m.type === "AddSplits" && m.pipeline === scan.index) assert.ok(m.splits.every((a) => a.attempt > 1), `step ${step.seq} (${step.text}) sends a split never sent before, while the gather holds ${rows} rows`);
      }
    }
    assert.ok(checked > 0, "the gather held enough");
    const first = e.events.find((s) => s.kind === "enough");
    assert.ok(first && e.messagesAt(first.seq).some((x) => x.dir === "event" && x.message.type === "SplitDone"), "the enough step is the one that takes the SplitDone");
  });

  test("step and wave", async () => {
    const q = db.compile("select s, count(*) from f group by s", { cluster: { nodes: 4 } });
    const execution = q.start();
    assert.equal(execution.done, false);
    assert.ok((await execution.wave()) <= 4);
    assert.ok(await execution.step());
    assert.throws(() => execution.result(), ExecutionError);
    const before = (execution.state() as any).next;
    assert.ok(before && typeof before.kind === "string");
    while (await execution.step());
    assert.equal(execution.result().length, 13);
    assert.equal(await execution.step(), false);
  });

  test("history: the state after any step", async () => {
    const { execution, state: end } = await run(joinSql, joinOpts);
    const ev = execution.events;
    assert.deepEqual(ev.map((e) => e.seq), ev.map((_, i) => i));
    assert.equal(ev[ev.length - 1]!.kind, "done");
    assert.equal(ev.filter((e) => e.kind === "process").length, end.splits.length, "one process step per split");
    const s0 = execution.state(0) as any;
    assert.equal(s0.units_run, 0);
    assert.equal(s0.splits.length, 0);
    // an assign step queues its split on a worker
    const assign = ev.find((e) => e.kind === "assign" && e.refs.split !== undefined)!;
    const split = (execution.state(assign.seq) as any).splits.find((x: any) => x.id === assign.refs.split);
    assert.equal(split.status, "queued");
    assert.equal(split.worker, assign.node);
    assert.match(split.reason, /room|owns|moved/);
    // a processed split stays queued for the coordinator until its SplitDone arrives
    const proc = ev.find((e) => e.kind === "process")!;
    const sp = (execution.state(proc.seq) as any).splits.find((x: any) => x.id === proc.refs.split);
    assert.equal(sp.status, "queued");
    assert.ok(sp.ran);
    const doneStep = ev.find((e) => e.kind === "split_done" && e.refs.split === proc.refs.split)!;
    assert.equal((execution.state(doneStep.seq) as any).splits.find((x: any) => x.id === proc.refs.split).status, "done");
    // outputs appear when the coordinator hears of them; buffers are sealed, then released
    const outputs = (st: any) => st.buffers.reduce((n: number, b: any) => n + b.outputs.length, 0);
    const first = ev.find((e) => e.kind === "split_done" && outputs(execution.state(e.seq)) > 0)!;
    assert.equal(outputs(execution.state(first.seq - 1)), 0);
    const sealed = ev.find((e) => e.kind === "pipeline_done" && e.refs.buffer !== undefined)!;
    assert.match((execution.state(sealed.seq) as any).buffers[sealed.refs.buffer!].status, /sealed|released/);
    assert.ok(end.buffers.every((b: any) => b.status === "released"));
    assert.ok(end.workers.every((w: any) => w.cache.length === 0 && w.queued.length === 0));
    // every state is plain data
    for (let i = 0; i < ev.length; i += 7) structuredClone(execution.state(i));
  });

  test("with the cost model, simulated time is deterministic and more workers finish sooner", async () => {
    const sql = "select s, sum(v) from f group by s";
    const a = await run(sql, { cluster: { nodes: 1, cpu: "model" } }), b = await run(sql, { cluster: { nodes: 1, cpu: "model" } });
    assert.equal(a.execution.elapsedNs, b.execution.elapsedNs);
    assert.deepEqual(a.execution.events.map((e) => e.text), b.execution.events.map((e) => e.text));
    const c = await run(sql, { cluster: { nodes: 4, cpu: "model" } });
    assert.ok(c.execution.elapsedNs < a.execution.elapsedNs * 0.6, `${c.execution.elapsedNs} vs ${a.execution.elapsedNs}`);
  });

  test("IO profiles change IO time only", async () => {
    const sql = "select count(*) from f where v > 10";
    const none = await run(sql, { cluster: { io: "none", cpu: "model" } }), slow = await run(sql, { cluster: { io: "slow", cpu: "model" } });
    assert.equal(none.state.nodes[0].time_ms.storage, 0);
    assert.ok(slow.state.nodes[0].time_ms.storage > 0);
    assert.equal(none.state.nodes[0].time_ms.cpu, slow.state.nodes[0].time_ms.cpu);
  });

  test("measured CPU: every operator's own time, adding up to the workers' CPU time", async () => {
    const sql = "select name, sum(v) from f join d on f.k = d.k where v > 3 group by name order by name";
    const m = await run(sql, { cluster: { nodes: 2, io: "none" } });
    assert.equal(m.state.cluster.cpu, "measured");
    const model = await run(sql, { cluster: { nodes: 2, io: "none", cpu: "model" } });
    assert.deepEqual(m.rows, model.rows);
    const workersCpu = m.state.nodes.reduce((a: number, w: any) => a + w.time_ms.cpu, 0);
    const opsCpu = m.state.pipelines.flatMap((p: any) => p.ops).reduce((a: number, o: any) => a + o.metrics.time_ms.cpu, 0);
    assert.ok(workersCpu > 0, "some CPU time was measured");
    assert.ok(Math.abs(workersCpu - opsCpu) < 1e-6 * Math.max(1, workersCpu), `${workersCpu} vs ${opsCpu}`);
    const scan = m.state.pipelines.flatMap((p: any) => p.ops).find((o: any) => o.label.startsWith("Scan(f"));
    assert.ok(scan.metrics.time_ms.cpu > 0, "decoding counts as the scan's CPU time");
  });

  test("memory: spilling when short, released at the end, out of memory when a table can't fit", async () => {
    const roomy = await run(joinSql, { cluster: { nodes: 2 }, planner: { joinStrategy: "shuffle" } });
    assert.ok(roomy.state.nodes.every((w: any) => w.memory.used === 0 && w.disk.used === 0), "everything released");
    const short = await run(joinSql, { cluster: { nodes: 2, memoryMB: 0.03, batchRows: 64 }, planner: { joinStrategy: "shuffle", shufflePartitions: 8 } });
    assert.ok(short.state.workers.some((w: any) => w.memory.spills > 0), "spilled");
    assert.deepEqual([...short.rows].sort(), [...roomy.rows].sort());
    await assert.rejects(run(joinSql, { cluster: { nodes: 2, memoryMB: 0.01, batchRows: 64 }, planner: { joinStrategy: "shuffle", shufflePartitions: 8 } }), OutOfMemoryError);
  });

  test("disk: a spill that doesn't fit on the worker's disk fails the query", async () => {
    const o = { nodes: 2, memoryMB: 0.03, batchRows: 64 };
    const short = await run(joinSql, { cluster: { ...o, diskMB: 64 }, planner: { joinStrategy: "shuffle", shufflePartitions: 8 } });
    const peak = Math.max(...short.state.nodes.map((w: any) => w.disk.peak));
    assert.ok(peak > 0 && short.state.nodes.every((w: any) => w.disk.capacity === 64 * 1024 * 1024));
    await assert.rejects(run(joinSql, { cluster: { ...o, diskMB: peak / 2 / 1024 / 1024 }, planner: { joinStrategy: "shuffle", shufflePartitions: 8 } }),
      (e: Error) => e instanceof OutOfDiskError && /ran out of disk/.test(e.message));
  });

  test("shuffle partitions: auto is 2 per worker", () => {
    const sql = "select k, count(*) from f group by k";
    for (const workers of [1, 3]) {
      const physical = kostka(db.compile(sql, { cluster: { nodes: workers } }).start()).plan;
      assert.deepEqual(physical.buffers.filter((b) => b.mode === "shuffle").map((b) => b.n), [2 * workers]);
    }
    const physical = kostka(db.compile(sql, { cluster: { nodes: 3 }, planner: { shufflePartitions: 5 } }).start()).plan;
    assert.deepEqual(physical.buffers.filter((b) => b.mode === "shuffle").map((b) => b.n), [5]);
  });

  test("a failed query keeps failing", async () => {
    const q = db.compile("select k + 9007199254740990 + k from f");
    const execution = q.start();
    await assert.rejects(execution.run(), ExecutionError);
    await assert.rejects(execution.step(), /failed/);
    const st = execution.state() as any;
    assert.ok(st.failed.error.includes("overflow"));
    assert.equal(execution.events[execution.events.length - 1]!.kind, "failed");
    assert.ok(messages(execution.events).some((m) => m.type === "SplitFailed"));
  });

  test("a join that multiplies rows emits them in batches of at most batchRows", async () => {
    // without filter_pushdown the join condition stays in a Filter above a cross join
    const rules = ["file_pruning", "join_reorder", "projection_pushdown", "topn"];
    // s1's 100 rows fit in one batch, and each meets all 500 rows of d: one batch in
    // makes 50,000 rows, 500 times batchRows
    const { state, rows } = await run("select count(*) from s1, d where s1.k = d.k", { rules, cluster: { nodes: 2, batchRows: 100 } });
    assert.deepEqual(rows, [[100]]);
    const probe = state.pipelines.flatMap((p: any) => p.ops).find((o: any) => o.label.startsWith("HashProbe(cross"));
    assert.equal(probe.metrics.rows_out, 100 * 500);
    assert.ok(probe.metrics.batches_out >= (100 * 500) / 100, `${probe.metrics.batches_out} batches`);
  });

  test("the coordinator refuses a plan estimated to produce more than a billion rows", async () => {
    const rules = ["file_pruning", "join_reorder", "projection_pushdown", "topn"];
    const sql = "select count(*) from f, d, skew where f.k = d.k and d.k = skew.k";
    const execution = db.compile(sql, { rules }).start();
    await assert.rejects(execution.run(), /Join cross is estimated to produce 6,000,000,000 rows.*about 25 minutes.*filter_pushdown/);
    assert.deepEqual(execution.events.map((e) => e.kind), ["start", "failed"]);
    assert.equal((execution.state() as any).units_run, 0);
    // with the rule, the same query runs
    assert.deepEqual((await run(sql)).rows, [[(await run("select count(*) from f join d on f.k = d.k join skew on d.k = skew.k")).rows[0]![0]]]);
  });

  test("runtime filters: build splits report keys, the coordinator skips probe files", async () => {
    const { state, rows, execution } = await run("select count(*) from f join d on f.k = d.k where d.name = 'name-3'", { cluster: { nodes: 2 } });
    assert.deepEqual(rows, [[8]]);
    const scan = state.pipelines.find((p: any) => p.label.startsWith("Scan(f"));
    assert.ok(scan.splits.total < 16, String(scan.splits.total));
    assert.equal(scan.skipped_files.length, 16 - scan.splits.total);
    assert.equal(state.filters[0].keys, 1);
    assert.ok(messages(execution.events).some((m) => m.type === "SplitDone" && m.text.includes("runtime filter")));
  });
});

describe("execution: a worker prefetches its next splits' input", () => {
  const o: QueryOptions = { cluster: { nodes: 2, cpu: "model", batchRows: 64, splitRows: 300 }, planner: { joinStrategy: "shuffle", shufflePartitions: 4 } };
  const IO = new Set(["storage", "network", "spill_write", "spill_read"]);

  test("on 2 nodes, a queued split's prefetch overlaps another split's CPU on its worker, and the split then reads no storage or network for it", async () => {
    const { state, rows, execution } = await run(joinSql, o);
    assert.equal(key(rows), key(await db.compile(joinSql, { ...o, cluster: { ...o.cluster, nodes: 1 } }).start().run()));
    const prefetches = state.units.filter((u: any) => u.prefetch);
    const splits = state.units.filter((u: any) => !u.prefetch);
    assert.ok(prefetches.length > 0 && prefetches.every((p: any) => p.thread === 1), "prefetches run on each worker's prefetch thread, after its core's");
    // a prefetch's IO and another split's CPU on the same worker, at the same time
    const overlaps = prefetches.filter((p: any) => splits.some((u: any) => u.worker === p.worker && u.split !== p.split
      && u.segments.some(([k, a, b]: any) => k === "cpu" && p.segments.some(([pk, pa, pb]: any) => IO.has(pk) && pa < b && a < pb))));
    assert.ok(overlaps.length > 0, "a prefetch read while another split computed");
    // each split that was prefetched reads none of that input from storage or the
    // network when it runs (the root's splits send their rows to the coordinator, so
    // they are left out)
    const root = state.pipelines.find((p: any) => p.root).index;
    const prefetched = splits.filter((u: any) => u.pipeline !== root && prefetches.some((p: any) => p.worker === u.worker && p.split === u.split && p.attempt === u.attempt));
    const files = prefetched.filter((u: any) => state.pipelines[u.pipeline].reads === "files");
    const pieces = prefetched.filter((u: any) => state.pipelines[u.pipeline].reads === "buffer");
    assert.ok(files.length > 0 && pieces.length > 0, `prefetched splits that read files (${files.length}) and pieces (${pieces.length})`);
    for (const u of prefetched) {
      assert.equal(u.time_ms.storage, 0, `split ${u.split} read no storage`);
      assert.equal(u.time_ms.network, 0, `split ${u.split} read nothing over the network`);
    }
    // the same splits read their input when nothing was prefetched for them: storage
    // for a file, the network for a piece of the other node
    const first = splits.filter((u: any) => !prefetched.includes(u) && u.pipeline !== root && state.pipelines[u.pipeline].reads === "files");
    assert.ok(first.length > 0 && first.every((u: any) => u.time_ms.storage > 0), "a split not prefetched reads its file from storage");
    // its prefetch ended no later than the split read it: a split that starts earlier
    // waits for it (wait:prefetch), and is shown doing so
    let early = 0;
    for (const u of prefetched) {
      const p = prefetches.find((x: any) => x.worker === u.worker && x.split === u.split && x.attempt === u.attempt);
      if (p.end_ms <= u.start_ms) continue;
      early++;
      assert.ok(u.segments.some(([k]: any) => k === "wait:prefetch"), `split ${u.split} started before its prefetch ended, and waited for it`);
    }
    assert.ok(early > 0, "some split started before its prefetch ended");
    // a split's prefetched blocks are freed when it ends: none is left
    for (const w of execution.workers) {
      const st = w.memory.state();
      assert.ok(![...st.memory.held, ...st.disk.held].some((g) => g.kind === "prefetch"), `W${w.id} holds no prefetched block at the end`);
    }
  });
});

describe("execution: fault tolerance", () => {
  const queries: [string, QueryOptions][] = [
    ["select name, sum(v), count(*) from f join d on f.k = d.k group by name", { cluster: { nodes: 3, cpu: "model", batchRows: 64, splitRows: 300 }, planner: { joinStrategy: "shuffle", shufflePartitions: 4 } }],
    ["select name, sum(v) from f join d on f.k = d.k group by name order by 2 desc limit 7", { cluster: { nodes: 2, cpu: "model" }, planner: { joinStrategy: "broadcast" } }],
    ["select count(*) from f", { cluster: { nodes: 2, cpu: "model" } }],
  ];

  for (const [sql, o] of queries) {
    test(`a worker stopped at any step: the same result (${sql.slice(0, 40)}…)`, async () => {
      const want = await db.compile(sql, o).start().run();
      // every third step before the query is done; the local tier stops at one of them
      const steps = await stepsToDone(db.compile(sql, o).start());
      const stops = pick(Array.from({ length: Math.ceil(steps / 3) }, (_, i) => i * 3), [4]);
      let reruns = 0, tried = 0;
      for (const at of stops) {
        const e = db.compile(sql, o).start();
        for (let i = 0; i < at; i++) await e.step();
        assert.ok(!e.done, `running after ${at} steps`);
        tried++;
        e.stopNode(at % 2);
        const got = await e.run();
        assert.equal(key(got), key(want), `stopped W${at % 2} after ${at} steps`);
        const st = e.state() as any;
        assert.equal(st.nodes[at % 2].status, "gone");
        assert.ok(e.events.some((x) => x.kind === "worker_gone"));
        // nothing ran on the gone worker after it was gone
        const gone = e.events.find((x) => x.kind === "worker_gone")!.seq;
        assert.ok(!st.units.some((u: any) => u.node === at % 2 && u.seq > gone));
        if (st.splits.some((s: any) => s.attempt > 1)) reruns++;
      }
      assert.equal(tried, stops.length, "stopped at every step picked");
      assert.ok(reruns > 0, "some split ran again");
    });
  }

  describe("a piece prefetched, or not, before its node stops", () => {
    const [sql, shuffle] = queries[0]!;
    const o = (io: string): QueryOptions => ({ ...shuffle, cluster: { ...shuffle.cluster, nodes: 2, io } });
    /** The pieces on W1 that a split reads, as a stream and whole. */
    const onW1 = (w: Work) => [...w.assigned.pieces, ...w.assigned.inputs.flatMap((i) => i.pieces)].filter((p) => p.worker === 1);
    /** The split queued on W0 that reads pieces on W1 and that `choose` picks. */
    const queued = (e: SimExecution, choose: (w: Work) => boolean) => [...e.workers[0]!.queues.values()].flat().find((w) => onW1(w).length > 0 && choose(w));
    /** Runs the query until W0 has a queued split that `choose` picks, stops node 1
     * then (if the split is `ok` with the time of the stop), and runs it to the end.
     * A first run finds the steps after which W0 has such a split; each is tried in
     * a run of its own. */
    async function stopWhen(io: string, choose: (w: Work) => boolean, ok: (w: Work, stoppedNs: number) => boolean) {
      const scout = kostka(db.compile(sql, o(io)).start());
      const ks: number[] = [];
      for (let k = 0; !scout.done; k++, await scout.step()) if (queued(scout, choose)) ks.push(k);
      for (const k of ks) {
        const e = kostka(db.compile(sql, o(io)).start());
        for (let i = 0; i < k; i++) await e.step();
        const work = queued(e, choose);
        assert.ok(work, `after ${k} steps, as in the first run`);
        e.stopNode(1);
        if (!ok(work, e.cluster.nodes[1]!.stopped!)) continue;
        const rows = await e.run();
        const ran = e.units.filter((u) => u.worker === 0 && u.split === work.assigned.split.id);
        return { e, work, rows, ran, k };
      }
      return assert.fail("no step had such a split queued on W0");
    }
    const copied = (w: Work) => !!w.prefetch && onW1(w).every((p) => w.prefetch!.pieces.has(`W1:${p.id}`));

    test("a copy read before the stop: the split finishes with it, and the rows are the same", async () => {
      const want = key(await db.compile(sql, o("none")).start().run());
      // with no IO cost a prefetch takes no time, so the stop comes after its reads
      const { e, work, rows, ran } = await stopWhen("none", copied, (w, at) => [...w.prefetch!.pieces.values()].every((b) => b.readAt <= at));
      assert.equal(key(rows), want);
      assert.equal(ran[0]?.attempt, work.assigned.attempt);
      assert.ok(ran[0]!.report, `split ${work.assigned.split.id} finished with the copies of W1's pieces`);
      assert.ok(!e.events.some((x) => x.kind === "split_failed" && x.refs.split === work.assigned.split.id), "and never failed");
    });

    test("a piece not prefetched yet: the split fails with a lost piece, runs again, and the rows are the same", async () => {
      const want = key(await db.compile(sql, o("cloud")).start().run());
      const { e, work, rows, ran } = await stopWhen("cloud", (w) => !w.prefetch, () => true);
      assert.equal(key(rows), want);
      assert.match(ran[0]?.failed ?? "", /PieceLostError: piece \d+ of B\d+ is gone with W1/);
      assert.ok(e.events.some((x) => x.kind === "split_failed" && x.refs.split === work.assigned.split.id));
      assert.ok(ran.some((u) => u.attempt > work.assigned.attempt && u.report), "it ran again, and finished");
    });

    test("a copy still being read when its node stopped was never read: the split fails with a lost piece", async () => {
      const want = key(await db.compile(sql, o("cloud")).start().run());
      // a prefetch is laid out ahead of the loop: the stop can come before its reads end
      const { e, work, rows, ran } = await stopWhen("cloud", copied, (w, at) => [...w.prefetch!.pieces.values()].some((b) => b.readAt > at));
      assert.equal(key(rows), want);
      assert.match(ran[0]?.failed ?? "", /PieceLostError/);
      assert.ok(e.events.some((x) => x.kind === "split_failed" && x.refs.split === work.assigned.split.id));
    });
  });

  test("stopWorker is kostka's name for stopNode: the worker on that node is gone", async () => {
    const [sql, o] = queries[2]!;
    const e = kostka(db.compile(sql, o).start());
    for (let i = 0; i < 5; i++) await e.step();
    e.stopWorker(1);
    assert.equal(e.state().nodes[1]!.status, "gone");
    assert.ok(e.events.some((x) => x.kind === "worker_gone" && x.node === 1));
    assert.equal(key(await e.run()), key(await db.compile(sql, o).start().run()));
  });

  test("state().workers: each worker with the node it is on, and gone with its node", async () => {
    const e = kostka(db.compile("select count(*) from f", { cluster: { nodes: 2 } }).start());
    await e.step();
    const before = e.state() as any;
    assert.deepEqual(before.workers.map((w: any) => [w.worker, w.node, w.status]), [[0, 0, "up"], [1, 1, "up"]]);
    assert.ok(before.workers.every((w: any) => Array.isArray(w.queued) && Array.isArray(w.cache)), "with its queues and cache");
    e.stopNode(1);
    const after = e.state() as any;
    assert.deepEqual(after.workers.map((w: any) => w.status), ["up", "gone"]);
    assert.equal(after.nodes[1].status, "gone");
  });

  test("stopNode on a node that does not exist names it and the nodes there are", async () => {
    const e = db.compile("select count(*) from f", { cluster: { nodes: 2 } }).start();
    assert.throws(() => e.stopNode(5), (err: Error) => err instanceof RangeError && err.message === "there is no node 5; the cluster has nodes 0 to 1");
    e.stopNode(1);
    assert.throws(() => e.stopNode(1), /node 1 is gone already/);
  });

  test("lost outputs are made again from their lineage", async () => {
    const [sql, o] = queries[0]!;
    const e = db.compile(sql, o).start();
    // stop a worker once the join's build and probe sides are done
    while (!e.events.some((x) => x.kind === "pipeline_done" && x.refs.pipeline === 1)) await e.step();
    const before = e.state() as any;
    const held = before.buffers.flatMap((b: any) => b.outputs.filter((x: any) => x.worker === 0 && x.status === "available"));
    assert.ok(held.length, "W0 holds outputs");
    e.stopNode(0);
    const after = e.state() as any;
    const lost = after.buffers.flatMap((b: any) => b.outputs.filter((x: any) => x.status === "lost"));
    assert.ok(lost.length > 0 && lost.every((x: any) => x.worker === 0));
    // the owners of W0's partitions are now workers that are up
    for (const p of after.pipelines) for (const w of Object.values(p.owners)) assert.notEqual(w, 0);
    await e.run();
    const end = e.state() as any;
    assert.ok(end.pipelines.some((p: any) => p.completions > 1), "a done pipeline ran again");
    assert.ok(end.splits.some((s: any) => s.attempt > 1));
  });

  // tla/MCLimit's case, as the simulation can take it. The scan has 4 files: the
  // first is large, so its split on W0 is slow, and the Limit's gather has enough
  // with its rows alone. W1 runs its two small splits, and the coordinator takes
  // both SplitDones; then node 1 stops while W0's SplitDone is on its way. Recovery
  // puts W1's two splits back to pending, to make their lost outputs again (the
  // Limit's reader has not started, so it still needs them); W0 has no room for
  // them. When the coordinator takes W0's SplitDone, it gives W0 one of them and the
  // gather has enough: the other one must still run, not be skipped, or the reader
  // waits forever for its output. (With 3 files W0 has room at once, and the
  // coordinator sends it the split before the gather has enough.)
  test("a Limit runs a split recovery put back, even once its gather has enough", async () => {
    const lim = await tables({ t: { columns: [["k", "int"], ["s", "string"]], rows: [] } }, 10_000);
    // strings that do not compress, so that the first file takes long to read
    let x = 1;
    const noise = () => Array.from({ length: 8 }, () => (x = (x * 1103515245 + 12345) % 2147483648).toString(16).padStart(8, "0")).join("");
    let k = 0;
    for (const n of [10_000, 10, 10, 10]) await lim.append("t", Array.from({ length: n }, () => [k++, noise()]), false);
    const sql = "select * from t limit 15";
    const o = { cluster: { nodes: 2, cpu: "model" as const, io: "slow" } };
    const e = kostka(lim.compile(sql, o).start());
    const ofScan = (kind: string, node: number) => e.events.filter((x) => x.kind === kind && x.refs.pipeline === 0 && x.node === node);
    // until the coordinator took W1's two SplitDones
    while (ofScan("split_done", 1).length < 2) {
      assert.ok(!e.done, "the scan's splits run before the query is done");
      await e.step();
    }
    const scan = e.plan.pipelines[0]!.source.reading();
    assert.ok(scan.kind === "files");
    assert.deepEqual(scan.files.map((f) => f.rowCount), [10_000, 10, 10, 10]);
    assert.equal(ofScan("process", 0).length, 1, "W0 ran its large split");
    assert.equal(ofScan("split_done", 0).length, 0, "W0's SplitDone is on its way");
    e.stopNode(1);
    const got = await e.run();
    const gone = e.events.findIndex((x) => x.kind === "worker_gone");
    assert.match(e.events[gone]!.text, /lineage: 2 splits of P0 \(2, 3\) run again/);
    // W0's SplitDone came after the stop, and the gather then held enough
    const done = e.events.findIndex((x) => x.kind === "split_done" && x.node === 0);
    assert.ok(done > gone);
    assert.match(e.events[done]!.text, /\(15 rows\)/);
    // both of W1's splits ran again, on W0, and none was skipped
    const st = e.state() as any;
    assert.deepEqual(st.splits.filter((s: any) => s.pipeline === 0).map((s: any) => [s.status, s.worker, s.attempt]), [["done", 0, 1], ["done", 0, 1], ["done", 0, 2], ["done", 0, 2]]);
    // the Limit has no order, so any 15 rows of the table, each once, are SQLite's answer
    const sqlite = await sqliteCopy(lim);
    const all = new Set(sqlite.prepare("select * from t").all().map((r) => JSON.stringify(Object.values(r))));
    assert.equal(got.length, sqlite.prepare(sql).all().length);
    assert.equal(new Set(got.map((r) => JSON.stringify(r))).size, got.length, "no row twice");
    assert.ok(got.every((r) => all.has(JSON.stringify(r))), "only rows of the table");
  });

  test("two workers stopped in turn; every worker stopped fails the query", async () => {
    const [sql, o] = queries[0]!;
    const want = await db.compile(sql, o).start().run();
    const e = db.compile(sql, o).start();
    for (let i = 0; i < 30; i++) await e.step();
    e.stopNode(1);
    assert.throws(() => e.stopNode(1), /gone already/);
    for (let i = 0; i < 30; i++) await e.step();
    e.stopNode(0);
    assert.equal(key(await e.run()), key(want));
    assert.throws(() => e.stopNode(2), /over/);

    const f = db.compile(sql, o).start();
    for (let i = 0; i < 10; i++) await f.step();
    for (const w of [0, 1, 2]) f.stopNode(w);
    await assert.rejects(f.run(), /every worker is gone/);
    assert.equal(f.events[f.events.length - 1]!.kind, "failed");
  });
});

describe("execution: one worker per node, a split per core", () => {
  const sql = "select name, sum(v), count(*) from f join d on f.k = d.k group by name";
  const o = (nodes: number, cores: number, more: QueryOptions = {}): QueryOptions =>
    ({ ...more, cluster: { nodes, cores, cpu: "model", batchRows: 64, splitRows: 300, ...more.cluster }, settings: { joinStrategy: "shuffle", ...more.settings } });

  /** Pairs of units of one worker that ran at the same time. */
  const overlapping = (units: readonly any[]) => units.flatMap((a, i) => units.slice(i + 1)
    .filter((b) => a.worker === b.worker && a.start_ms < b.end_ms && b.start_ms < a.end_ms).map((b) => [a, b]));

  test("2 nodes of 2 cores: a worker on each, and two splits of one worker run at the same time, each on its own thread", async () => {
    const m = await run(sql, o(2, 2));
    assert.deepEqual(m.state.workers.map((w: any) => [w.worker, w.node, w.cores]), [[0, 0, 2], [1, 1, 2]]);
    assert.deepEqual(m.state.nodes.map((n: any) => n.threads.length), [3, 3], "a thread per core, and the worker's prefetch thread");
    assert.equal(m.physical.settings.workers, 2, "a plan for one worker per node");
    const splits = m.state.units.filter((u: any) => !u.prefetch);
    const pairs = overlapping(splits);
    assert.ok(pairs.length > 0, "two splits of a worker ran at the same time");
    assert.ok(pairs.every(([a, b]) => a.thread !== b.thread), "each on its own thread: a thread runs one split at a time");
    // each worker ran splits on both of its threads: thread and worker ids differ
    for (const w of [0, 1]) assert.deepEqual(new Set(splits.filter((u: any) => u.worker === w).map((u: any) => u.thread)), new Set([0, 1]), `W${w} used both cores`);
    assert.ok(m.state.units.every((u: any) => u.node === u.worker), "a split, and a prefetch, runs on its worker's node");
    assert.ok(m.state.units.every((u: any) => u.prefetch === (u.thread === 2)), "prefetches run on the prefetch thread, splits on the cores' threads");
    assert.equal(key(m.rows), key(await db.compile(sql, o(1, 1)).start().run()));
  });

  test("state(at): the splits running on each core of a worker at the time of the step", async () => {
    const e = kostka(db.compile(sql, o(2, 2)).start());
    await e.run();
    let both = 0;
    for (let at = 0; at < e.events.length; at++) {
      const st = e.state(at) as any;
      for (const w of st.workers) {
        const cores = w.running.map((r: any) => r.core);
        assert.equal(new Set(cores).size, cores.length, `step ${at}: one split per core of W${w.worker}`);
        assert.ok(cores.every((c: number) => c >= 0 && c < 2), `step ${at}: W${w.worker}'s cores are 0 and 1`);
        for (const r of w.running) {
          const u = st.units.find((x: any) => !x.prefetch && x.worker === w.worker && x.split === r.split && x.attempt === r.attempt);
          assert.ok(u && u.thread === r.core && u.start_ms === r.start_ms && u.end_ms === r.end_ms, `step ${at}: W${w.worker} runs split ${r.split}, which it ran on core ${r.core}`);
        }
        if (cores.length === 2) both++;
      }
    }
    assert.ok(both > 0, "at some step a worker ran a split on each of its 2 cores");
    // a step where a worker processed a split shows that split running
    const p = e.events.find((x) => x.kind === "process")!;
    assert.ok((e.state(p.seq) as any).workers[p.node!].running.some((r: any) => r.split === p.refs.split));
  });

  for (const [what, q, more] of [
    ["shuffle join", sql, {}],
    ["broadcast join with a limit", "select name, sum(v) from f join d on f.k = d.k group by name order by 2 desc limit 7", { settings: { joinStrategy: "broadcast" } }],
  ] as const) {
    test(`2 cores per node, a node stopped at any step (${what}): its worker is gone, and the same result`, async () => {
      const opts = o(2, 2, more);
      const want = key(await db.compile(q, opts).start().run());
      // every fourth step before the query is done; the local tier stops at one
      const steps = await stepsToDone(db.compile(q, opts).start());
      const every = Array.from({ length: Math.ceil(steps / 4) }, (_, i) => i * 4);
      assert.ok(every.length >= 10, `${every.length} steps to stop at`);
      const stops = pick(every, [4]);
      let tried = 0, reruns = 0;
      for (const at of stops) {
        const e = kostka(db.compile(q, opts).start());
        for (let i = 0; i < at; i++) await e.step();
        assert.ok(!e.done, `running after ${at} steps`);
        // the stops take node 0 and node 1 in turn
        const n = (at / 4) % 2;
        e.stopNode(n);
        const gone = messages(e.events).filter((m) => m.type === "WorkerGone").map((m) => m.text);
        assert.deepEqual(gone, [`WorkerGone: W${n}`], `stopped node ${n} after ${at} steps: a WorkerGone for its worker`);
        assert.equal(key(await e.run()), want, `stopped node ${n} after ${at} steps`);
        const st = e.state() as any;
        assert.deepEqual(st.workers.map((w: any) => w.status), [0, 1].map((w) => (w === n ? "gone" : "up")));
        const first = e.events.find((x) => x.kind === "worker_gone")!.seq;
        assert.ok(!st.units.some((u: any) => u.node === n && u.seq > first), "nothing ran on the node once it was gone");
        if (st.splits.some((s: any) => s.attempt > 1)) reruns++;
        tried++;
      }
      assert.equal(tried, stops.length, "stopped at every step picked");
      assert.ok(reruns > 0, "some split ran again");
    });
  }

  test("what W1 sent and was not delivered is lost with its node, node 1", async () => {
    const e = kostka(db.compile(sql, o(2, 2)).start());
    // step until W1 has just run a split: its SplitDone is queued, not delivered yet
    const ranOnW1 = () => {
      const last = e.events[e.events.length - 1]!;
      return last.kind === "process" && last.messages.some((m) => m.from === "W1" && m.type === "SplitDone");
    };
    while (!ranOnW1()) assert.ok(await e.step(), "W1 ran a split before the query was done");
    const stoppedAt = e.events.length;
    e.stopNode(1);
    const after = messages(e.events).filter((m) => m.step >= stoppedAt);
    assert.ok(after.some((m) => m.dir === "lost" && m.from === "W1" && m.type === "SplitDone"), "W1's SplitDone is logged as lost with node 1");
    await e.run();
    const handled = messages(e.events).filter((m) => m.step >= stoppedAt && m.dir === "event" && m.from === "W1" && m.kind === "split_done");
    assert.deepEqual(handled, [], "the coordinator never handled it");
  });

  test("1 node of 2 cores: a broadcast join builds its hash table once, though two probe splits run at the same time", async () => {
    const q = "select name, sum(v) from f join d on f.k = d.k group by name";
    // no IO cost, so the two probe splits' scans end together, and the second needs
    // the table while the first is still building it
    const opts = o(1, 2, { cluster: { io: "none" }, settings: { joinStrategy: "broadcast" } });
    const e = kostka(db.compile(q, opts).start());
    // the cache right after each step: the most hits the table had
    let hits = 0;
    while (await e.step()) for (const c of e.workers[0]!.cache.values()) hits = Math.max(hits, c.hits);
    const probe = e.plan.pipelines.find((p) => p.chain.some((op) => op.wholeInputs().some((wi) => wi.per === "all")))!;
    assert.ok(probe, "a pipeline probes a broadcast hash table");
    const j = probe.chain.findIndex((op) => op.wholeInputs().length > 0);
    const units = e.units.filter((u) => u.pipeline === probe.index && u.report);
    assert.ok(units.length >= 4, `${units.length} probe splits`);
    // the build's metrics: one split built the table, every other used it
    const builds = units.map((u) => (u.report!.ops[j]!.state.tables as { builds: number }[])[0]!.builds);
    assert.deepEqual(builds.filter((b) => b === 1).length, 1, "the table was built once");
    assert.equal(units.filter((u) => u.report!.tables.length > 0).length, 1, "one split says it built and cached the table");
    assert.equal(hits, units.length - 1, "every other probe split hit the worker's cache");
    // two probe splits ran at the same time, on the two threads
    const pairs = overlapping(units.map((u) => ({ ...u, start_ms: u.start, end_ms: u.end })));
    assert.ok(pairs.some(([a, b]) => a.thread !== b.thread), "two probe splits ran at the same time");
    // the one that needed the table while it was being built waited for it
    const builder = units.find((u) => u.report!.tables.length > 0)!;
    const waited = units.filter((u) => u.report!.segments.some(([k]) => k === "wait:table"));
    assert.ok(waited.length > 0, "a probe split waited for the table being built");
    assert.ok(waited.every((u) => u.thread !== builder.thread && u.start < builder.end), "only while the other core was building it");
    assert.equal(key(e.result()), key(await db.compile(q, o(1, 1, { settings: { joinStrategy: "broadcast" } })).start().run()));
  });

  // loading TPC-DS takes about 25 s on a small machine: the full tier only
  if (full) test("TPC-DS X1 at scale 0.01 on 2 nodes of 2 cores: no worker holds more than 4 splits at any step, across pipelines", async () => {
    const tpcds = openDatabase();
    await tpcds.loadTpcds(0.01);
    const x1 = TPCDS.find((q) => q.id === "x1");
    assert.ok(x1, "there is a query x1");
    const e = kostka(tpcds.compile(x1.sql, { cluster: { nodes: 2, cores: 2, cpu: "model" } }).start());
    assert.equal((await e.run()).length, 100);
    let filled = 0, mixed = 0;
    for (let at = 0; at < e.events.length; at++) {
      const st = e.state(at) as any;
      for (const w of st.workers) {
        // what the worker holds: queued, and running on its cores at the time of the step
        const holds = w.queued.reduce((a: number, q: any) => a + q.splits.length, 0) + w.running.length;
        assert.ok(holds <= 4, `step ${at}: W${w.worker} holds ${holds} splits`);
        // what the coordinator counts: splits queued on it, not reported done
        const counted = st.splits.filter((x: any) => x.status === "queued" && x.worker === w.worker);
        assert.ok(counted.length <= 4, `step ${at}: the coordinator has ${counted.length} splits queued on W${w.worker}`);
        if (counted.length === 4) filled++;
        if (new Set(counted.map((x: any) => x.pipeline)).size > 1) mixed++;
      }
    }
    assert.ok(filled > 0, "a worker was full at some step");
    assert.ok(mixed > 0, "a worker held splits of two pipelines at once");
  });
});
