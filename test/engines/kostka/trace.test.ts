// exportTrace (src/engines/kostka/trace.ts): the trace of a kostka run in the model's
// terms. Checked on the recovery test's shuffle join on 2 nodes of 2 cores and a node
// stopped (the records' messages, one to one with the history's; the plan's shape;
// the splits made; a split's worker, not its thread), on the runtime filter query
// (fewer file tokens than files, the skipped files named), and that the trace is
// plain data; what a stop finds prefetched, on trace validation's join on 2 cores
// (a split that finishes with a copy, one that fails for a piece not prefetched;
// the local test tier stops only at the two steps that find them), and how copiesAt
// counts an output's copies.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { Database } from "../../../src/api/database.ts";
import type { QueryOptions } from "../../../src/api/query.ts";
import type { Execution } from "../../../src/execution/engine.ts";
import { emptyTotals } from "../../../src/engines/kostka/coordinator/state.ts";
import { describeMessage } from "../../../src/engines/kostka/protocol.ts";
import type { PieceRef } from "../../../src/engines/kostka/physical/buffer.ts";
import { SimExecution, type NodeStop } from "../../../src/engines/kostka/sim.ts";
import { copiesAt, exportTrace, fileToken, traceMessage, type Trace, type TraceMessage } from "../../../src/engines/kostka/trace.ts";
import type { Prefetched } from "../../../src/engines/kostka/worker/worker.ts";
import { TRACE_QUERIES } from "../../../tools/tla-traces.ts";
import { tables } from "../../helpers/db.ts";
import { stepsToDone } from "../../helpers/steps.ts";
import { pick } from "../../helpers/tier.ts";

let db: Database;
before(async () => {
  // the tables of test/engines/kostka/execution.test.ts that these queries read
  db = await tables({
    f: { columns: [["k", "int"], ["v", "float"], ["s", "string"]], rows: Array.from({ length: 4000 }, (_, i) => [i % 500, i * 0.5, `s${i % 13}`]) },
    d: { columns: [["k", "int"], ["name", "string"]], rows: Array.from({ length: 500 }, (_, i) => [i, `name-${i}`]) },
  }, 250);
});

function kostka(e: Execution): SimExecution {
  assert.ok(e instanceof SimExecution, "a kostka execution");
  return e;
}

const joinSql = "select name, sum(v), count(*) from f join d on f.k = d.k group by name";
// the recovery test's shuffle join on 2 nodes of 2 cores: W0 on node 0 and W1 on
// node 1, each running splits on threads 0 and 1
const joinOpts: QueryOptions = { cluster: { nodes: 2, cores: 2, cpu: "model", batchRows: 64, splitRows: 300 }, settings: { joinStrategy: "shuffle", shufflePartitions: 4 } };
const STOP_AFTER_STEPS = 41;

/** The shuffle join with node 1 stopped after 41 calls of step() (as the recovery
 * test counts them; a call may record several steps of the history), run to the end;
 * and the step of the history the stop came before. */
async function stoppedJoin(): Promise<{ e: SimExecution; stoppedAt: number }> {
  const e = kostka(db.compile(joinSql, joinOpts).start());
  for (let i = 0; i < STOP_AFTER_STEPS; i++) await e.step();
  assert.ok(!e.done, `running after ${STOP_AFTER_STEPS} steps`);
  const stoppedAt = e.events.length;
  e.stopNode(1);
  await e.run();
  return { e, stoppedAt };
}

const KINDS = ["AddSplits", "ReleaseBuffer", "SplitDone", "SplitFailed", "WorkerGone"] as const;

describe("exportTrace", () => {
  let e: SimExecution;
  let trace: Trace;
  let stoppedAt: number;
  before(async () => {
    ({ e, stoppedAt } = await stoppedJoin());
    trace = exportTrace(e);
  });

  test("one record per step of the history, in order, with its messages one to one", () => {
    assert.equal(trace.records.length, e.events.length);
    let compared = 0;
    trace.records.forEach((r, i) => {
      const step = e.events[i]!;
      assert.equal(r.seq, step.seq);
      assert.equal(r.kind, step.kind);
      assert.equal(r.text, step.text);
      assert.equal(r.node, step.node);
      assert.equal(r.pipeline, step.refs.pipeline ?? null);
      assert.equal(r.messages.length, step.messages.length, `step ${i}: as many values as logged messages`);
      r.messages.forEach((m, j) => {
        const logged = step.messages[j]!;
        assert.equal(m.dir, logged.dir, `step ${i}, message ${j}`);
        assert.equal(m.message.type, logged.type, `step ${i}, message ${j}`);
        // the value sim.ts kept is the message the line describes, and the record's
        // is that value as the trace has it
        const sent = e.messagesAt(i)[j]!;
        assert.equal(sent.dir, m.dir);
        assert.equal(logged.text, `${m.dir === "lost" ? "lost with node 1: " : ""}${describeMessage(sent.message)}`, `step ${i}, message ${j}`);
        assert.deepEqual(m.message, traceMessage(sent.message));
        // the value is the message the line describes: the same worker
        if (m.message.type !== "WorkerGone") assert.ok([logged.from, logged.to].includes(`W${m.message.worker}`), `step ${i}, message ${j}: ${logged.text}`);
        else assert.equal(logged.text.endsWith(`W${m.message.worker}`), true);
        compared++;
      });
    });
    assert.equal(compared, e.events.reduce((a, s) => a + s.messages.length, 0), "every logged message was compared");
    assert.ok(compared > 50, `${compared} messages`);
  });

  test("every kind of command and event appears, with lost events, and the stop", () => {
    const all = trace.records.flatMap((r) => r.messages);
    for (const kind of KINDS) assert.ok(all.some((m) => m.message.type === kind), `a ${kind}`);
    assert.ok(all.some((m) => m.dir === "lost"), "an event lost with node 1");
    const lostFailed = all.find((m) => m.message.type === "SplitFailed");
    assert.ok(lostFailed && lostFailed.message.type === "SplitFailed" && lostFailed.message.lost !== null, "a SplitFailed for a lost piece");
    assert.deepEqual(trace.records.filter((r) => r.stopped !== null).map((r) => [r.seq, r.stopped]), [[stoppedAt, 1]]);
    // the WorkerGone of node 1's worker, W1, in the step of the stop
    const gone = trace.records.flatMap((r) => r.messages.filter((m) => m.message.type === "WorkerGone").map((m) => [r.seq, m.message.worker]));
    assert.deepEqual(gone, [[stoppedAt, 1]]);
    assert.equal(trace.records[stoppedAt]!.kind, "worker_gone");
  });

  test("messages are values with no rows, metrics, filter keys or piece sizes", () => {
    const keys = new Set<string>();
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x !== null && typeof x === "object") for (const [k, v] of Object.entries(x)) { keys.add(k); walk(v); }
    };
    walk(trace.records.map((r) => r.messages));
    for (const k of ["rows", "bytes", "unit", "keys", "time", "ops"]) assert.ok(!keys.has(k), `no ${k}`);
    // a SplitDone names the pieces it wrote and their partitions
    const done = trace.records.flatMap((r) => r.messages).find((m) => m.message.type === "SplitDone" && m.message.pieces.length > 1);
    assert.ok(done && done.message.type === "SplitDone");
    assert.deepEqual(done.message.partitions, [...new Set(done.message.pieces.map((p) => p.partition))].sort((a, b) => a - b));
    // the result's split says it carried result rows
    const root = e.plan.pipelines.indexOf(e.plan.root);
    assert.ok(trace.records.flatMap((r) => r.messages).some((m) => m.message.type === "SplitDone" && m.message.pipeline === root && m.message.result));
  });

  test("the plan's shape: pipelines, buffers, workers and their nodes", () => {
    const p = trace.plan;
    assert.deepEqual(p.workers, [{ worker: 0, node: 0 }, { worker: 1, node: 1 }]);
    assert.equal(p.queueDepth, e.coordinator.settings.queueDepth);
    assert.equal(p.pipelines.length, e.plan.pipelines.length);
    assert.equal(p.buffers.length, e.plan.buffers.length);
    for (const b of e.plan.buffers) {
      assert.deepEqual(p.buffers[b.index], { buffer: b.index, mode: b.mode, n: b.n, partitioning: b.partitioning, producer: b.producer, consumers: b.consumers, enough: b.enough });
    }
    // two scans shuffled into 4 partitions sharing a partitioning, a join reading the
    // build side whole per partition
    const shuffles = p.buffers.filter((b) => b.mode === "shuffle");
    assert.ok(shuffles.length >= 2 && shuffles.every((b) => b.n === 4));
    const join = p.pipelines.find((x) => x.wholeInputs.some((w) => w.per === "partition"));
    assert.ok(join && join.source.kind === "buffer");
    const build = join.wholeInputs[0]!.buffer;
    assert.equal(p.buffers[build]!.partitioning, p.buffers[join.source.buffer]!.partitioning);
    assert.deepEqual([...join.dependsOn].sort(), [p.buffers[build]!.producer, p.buffers[join.source.buffer]!.producer].sort());
    const scans = p.pipelines.filter((x) => x.source.kind === "files");
    assert.equal(scans.length, 2);
    for (const s of scans) {
      assert.ok(s.source.kind === "files" && s.source.files.length > 1 && s.source.tokens.length === s.source.files.length, "every file of a scan has a token");
      assert.notEqual(s.sink, null);
    }
    assert.equal(p.pipelines.filter((x) => x.sink === null).length, 1, "one pipeline writes the result");
  });

  test("the splits made at each plan step, with what each reads", () => {
    const made = trace.records.flatMap((r) => r.made.map((s) => ({ ...s, seq: r.seq, step: r.kind })));
    assert.equal(made.length, e.coordinator.state.splits.length, "every split, made once");
    assert.ok(made.every((s) => s.step === "plan"), "splits are made only at plan steps");
    for (const r of trace.records.filter((x) => x.kind === "plan")) assert.ok(r.pipeline !== null && r.made.every((s) => s.pipeline === r.pipeline), `step ${r.seq} names the pipeline it makes ready`);
    assert.deepEqual(made.map((s) => s.split), e.coordinator.state.splits.map((s) => s.split.id));
    for (const s of made) {
      const x = e.coordinator.state.split(s.split).split;
      if (s.kind === "file") {
        assert.ok(x.kind === "file");
        assert.equal(s.path, x.file.path);
        assert.equal(s.token, fileToken(x.id));
      } else {
        assert.ok(x.kind === "buffer");
        assert.deepEqual(s.reads, x.outputs.map((o) => ({ split: o.split, partition: o.partition })));
        assert.equal(s.partition, x.partition);
      }
    }
    assert.ok(made.some((s) => s.kind === "buffer" && s.reads.length > 0), "a split that reads outputs");
    // every file token is a split made from a file
    assert.deepEqual(trace.files.map((f) => f.token), made.filter((s) => s.kind === "file").map((s) => s.kind === "file" ? s.token : ""));
  });

  test("partition owners after each step, and they move off the stopped node", () => {
    const at = (seq: number) => trace.records[seq]!.owners;
    const first = trace.records.findIndex((r) => r.owners.length > 0);
    assert.ok(first >= 0 && trace.records[first]!.kind === "plan", "owners are given at a plan step");
    for (const r of trace.records.slice(stoppedAt)) assert.ok(r.owners.every((o) => o.worker === 0), `step ${r.seq}: every owner is W0, on node 0`);
    for (const [x, h] of e.coordinator.state.owners) {
      for (const r of trace.records) {
        const want = Object.entries(h.after(r.seq) ?? {}).map(([part, w]) => ({ partitioning: x, partition: Number(part), worker: w }));
        assert.deepEqual(at(r.seq).filter((o) => o.partitioning === x), want, `step ${r.seq}`);
      }
    }
  });

  test("a split's record names its worker and node, not the thread it ran on", () => {
    // a split W1 ran on its thread 0, and one W0 ran on its thread 1
    for (const [worker, thread] of [[1, 0], [0, 1]] as const) {
      const u = e.units.find((x) => x.worker === worker && x.thread === thread);
      assert.ok(u, `W${worker} ran a split on thread ${thread}`);
      const r = trace.records[u.seq]!;
      assert.equal(r.kind, "process");
      assert.equal(r.worker, worker);
      assert.equal(r.node, worker, "worker n is on node n");
    }
  });

  test("plain data: JSON.stringify, parsed back, is deep equal to it", () => {
    assert.deepEqual(JSON.parse(JSON.stringify(trace)), trace);
  });
});

describe("exportTrace: what a stop finds prefetched", () => {
  // trace validation's run on 2 nodes of 2 cores (shuffle_join_cores in
  // tools/tla-traces.ts), with node `at % 2` stopped after every third call of step()
  const q = TRACE_QUERIES.find((x) => x.name === "shuffle_join_cores")!;
  /** The run stopped after `at` calls of step(), to the end, with its trace. */
  async function stopped(at: number): Promise<{ e: SimExecution; trace: Trace } | null> {
    const e = kostka(db.compile(q.sql, q.options).start());
    for (let i = 0; i < at; i++) await e.step();
    if (e.done) return null;
    e.stopNode(at % 2);
    await e.run();
    return { e, trace: exportTrace(e) };
  }
  /** The events the coordinator took, of every record. */
  const taken = (t: Trace) => t.records.flatMap((r) => r.messages.filter((m) => m.dir === "event").map((m) => m.message));

  test("among the traces: a split that finishes with a piece prefetched before its node stopped, and one that fails with a piece lost before it was prefetched", async () => {
    let finished: string | null = null, failed: string | null = null;
    // every third step before the run is done, until both are found; the local tier
    // tries only the two that find them (after 36 and 45 steps)
    const steps = await stepsToDone(db.compile(q.sql, q.options).start());
    const ats = pick(Array.from({ length: Math.ceil(steps / 3) }, (_, i) => i * 3), [12, 15]);
    for (const at of ats) {
      if (finished && failed) break;
      const run = await stopped(at);
      assert.ok(run, `running after ${at} steps`);
      const { e, trace } = run;
      const stop = e.stops[0]!;
      const rec = trace.records[stop.before]!;
      assert.equal(rec.stopped, stop.node);
      assert.ok(trace.records.every((r) => r === rec || r.copies.length === 0), "only the stop's record has copies");
      for (const c of rec.copies) {
        // the code had a copy of every piece of the output that the split reads,
        // read before the stop
        const pieces = stop.copies.filter((x) => x.worker === c.worker && x.split === c.split && x.attempt === c.attempt && x.ref.split === c.output.split && x.ref.partition === c.output.partition);
        assert.ok(pieces.length > 0 && pieces.every((x) => x.copy !== null && x.copy.readAt <= stop.at && x.ref.worker === stop.node));
        const done = taken(trace).some((m) => m.type === "SplitDone" && m.worker === c.worker && m.split === c.split && m.attempt === c.attempt);
        if (done) finished ??= `split ${c.split} after ${at} steps`;
      }
      for (const m of taken(trace)) {
        if (m.type !== "SplitFailed" || m.lost?.worker !== stop.node) continue;
        // queued at the stop, reading a piece on the stopped node, with no copy of it
        const queued = stop.copies.find((x) => x.worker === m.worker && x.split === m.split && x.attempt === m.attempt && x.ref.id === m.lost!.piece);
        if (queued && queued.copy === null && !rec.copies.some((c) => c.worker === m.worker && c.split === m.split && c.attempt === m.attempt && c.output.split === queued.ref.split && c.output.partition === queued.ref.partition)) {
          failed ??= `split ${m.split} after ${at} steps`;
        }
      }
    }
    assert.ok(finished, "a split finished with a copy prefetched before the stop");
    assert.ok(failed, "a split failed for a piece lost before it was prefetched");
  });

});

describe("copiesAt", () => {
  const ref = (id: number, split: number, partition: number): PieceRef => ({ id, buffer: 0, partition, worker: 1, split, rows: 1, bytes: 10 });
  const copy = (readAt: number, dropped = false): Prefetched => ({ bytes: 10, rows: [], readAt, readyAt: readAt, spilled: false, dropped });
  const stop = (copies: NodeStop["copies"]): NodeStop => ({ node: 1, before: 5, at: 100, copies });

  test("an output counts when the split had a copy of each of its pieces, by worker, split, attempt and output, in order", () => {
    const s = stop([
      { worker: 0, split: 9, attempt: 1, ref: ref(1, 3, 0), copy: copy(50) },
      { worker: 0, split: 9, attempt: 1, ref: ref(2, 3, 0), copy: copy(60) },
      // one piece of output (4, 0) with no copy: the split will not find it
      { worker: 0, split: 9, attempt: 1, ref: ref(3, 4, 0), copy: copy(60) },
      { worker: 0, split: 9, attempt: 1, ref: ref(4, 4, 0), copy: null },
      { worker: 0, split: 8, attempt: 2, ref: ref(1, 3, 0), copy: copy(70) },
    ]);
    assert.deepEqual(copiesAt(s, new Set()), [
      { worker: 0, split: 8, attempt: 2, output: { split: 3, partition: 0 } },
      { worker: 0, split: 9, attempt: 1, output: { split: 3, partition: 0 } },
    ]);
  });

  test("a copy dropped after the stop counts only if its split did not fail for a lost piece", () => {
    const s = stop([{ worker: 0, split: 9, attempt: 1, ref: ref(1, 3, 0), copy: copy(50, true) }]);
    // the split finished: it read the copy before it was dropped
    assert.deepEqual(copiesAt(s, new Set()), [{ worker: 0, split: 9, attempt: 1, output: { split: 3, partition: 0 } }]);
    // it failed for a lost piece: the copy was dropped before it read it
    assert.deepEqual(copiesAt(s, new Set(["0:9:1"])), []);
    // another attempt's failure says nothing of this one
    assert.equal(copiesAt(s, new Set(["0:9:2"])).length, 1);
  });
});

describe("exportTrace: a runtime filter that skips files", () => {
  test("fewer file tokens than the scanned table has files, and the skipped files named", async () => {
    // the runtime filter query of test/engines/kostka/execution.test.ts
    const e = kostka(db.compile("select count(*) from f join d on f.k = d.k where d.name = 'name-3'", { cluster: { nodes: 2 } }).start());
    assert.deepEqual(await e.run(), [[8]]);
    const trace = exportTrace(e);
    const scans = trace.plan.pipelines.filter((p) => p.source.kind === "files" && p.source.filtered);
    assert.equal(scans.length, 1, "one scan with a runtime filter");
    const scan = scans[0]!;
    assert.ok(scan.source.kind === "files");
    const tokens = trace.files.filter((f) => f.pipeline === scan.pipeline);
    assert.equal(scan.source.files.length, 16, "f has 16 files");
    assert.ok(tokens.length < 16, `${tokens.length} file tokens`);
    assert.deepEqual(scan.source.tokens, tokens.map((t) => t.token));
    assert.equal(scan.source.skipped.length, 16 - tokens.length);
    // the skipped files are named, and are the files with no token
    assert.deepEqual([...scan.source.skipped, ...tokens.map((t) => t.path)].sort(), [...scan.source.files].sort());
    assert.ok(trace.plan.pipelines.some((p) => p.source.kind === "files" && !p.source.filtered), "the build scan has no runtime filter");
    assert.deepEqual(JSON.parse(JSON.stringify(trace)), trace);
  });
});

describe("traceMessage", () => {
  test("keeps what the model needs of each kind, and drops rows, metrics and keys", () => {
    const piece = { id: 7, buffer: 1, partition: 2, worker: 3, split: 4, rows: 10, bytes: 100 };
    const out: TraceMessage[] = [
      traceMessage({ type: "AddSplits", worker: 3, pipeline: 1, filters: [{ filter: 0, keys: [1, 2], lo: 1, hi: 2 }], splits: [{ split: { kind: "buffer", id: 9, pipeline: 1, buffer: 1, partition: 2, outputs: [{ split: 4, partition: 2 }], part: 0, parts: 1, rows: 10, bytes: 100, label: "x" }, attempt: 2, pieces: [piece], inputs: [{ buffer: 0, partition: 2, pieces: [] }] }] }),
      traceMessage({ type: "ReleaseBuffer", worker: 1, buffer: 0 }),
      traceMessage({ type: "SplitDone", worker: 3, pipeline: 1, split: 9, attempt: 2, pieces: [piece, { ...piece, id: 8, partition: 0 }, { ...piece, id: 9 }], filters: [{ filter: 0, keys: [1], lo: 1, hi: 1 }], result: [[1]], unit: { start: 0, end: 1, time: emptyTotals().time, segments: [], ops: [], tables: [] } }),
      traceMessage({ type: "SplitFailed", worker: 3, pipeline: 1, split: 9, attempt: 2, error: "e", name: "PieceLostError", lost: { worker: 1, piece: 7 } }),
      traceMessage({ type: "WorkerGone", worker: 1 }),
    ];
    const p = { id: 7, buffer: 1, partition: 2, worker: 3, split: 4 };
    assert.deepEqual(out, [
      { type: "AddSplits", worker: 3, pipeline: 1, filters: [0], splits: [{ split: 9, attempt: 2, pieces: [p], inputs: [{ buffer: 0, partition: 2, pieces: [] }] }] },
      { type: "ReleaseBuffer", worker: 1, buffer: 0 },
      { type: "SplitDone", worker: 3, pipeline: 1, split: 9, attempt: 2, pieces: [p, { ...p, id: 8, partition: 0 }, { ...p, id: 9 }], partitions: [0, 2], filters: [0], result: true },
      { type: "SplitFailed", worker: 3, pipeline: 1, split: 9, attempt: 2, error: "e", name: "PieceLostError", lost: { worker: 1, piece: 7 } },
      { type: "WorkerGone", worker: 1 },
    ]);
  });
});
