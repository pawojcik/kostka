// exportTrace (src/engines/kostka/trace.ts): the trace of a kostka run in the model's
// terms. Checked on the recovery test's shuffle join with 2 workers per node and a
// node stopped (the records' messages, one to one with the history's; the plan's
// shape; the splits made; worker and node ids apart), on the runtime filter query
// (fewer file tokens than files, the skipped files named), and that the trace is
// plain data.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { Database } from "../../../src/api/database.ts";
import type { QueryOptions } from "../../../src/api/query.ts";
import type { Execution } from "../../../src/execution/engine.ts";
import { emptyTotals } from "../../../src/engines/kostka/coordinator/state.ts";
import { describeMessage } from "../../../src/engines/kostka/protocol.ts";
import { SimExecution } from "../../../src/engines/kostka/sim.ts";
import { exportTrace, fileToken, traceMessage, type Trace, type TraceMessage } from "../../../src/engines/kostka/trace.ts";
import { tables } from "../../helpers/db.ts";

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
// the recovery test's shuffle join, with 2 workers on each of 2 nodes: W0 and W2 on
// node 0, W1 and W3 on node 1
const joinOpts: QueryOptions = { cluster: { nodes: 2, cpu: "model", batchRows: 64, splitRows: 300 }, settings: { joinStrategy: "shuffle", shufflePartitions: 4, workersPerNode: 2 } };
const STOP_AFTER_STEPS = 40;

/** The shuffle join with node 1 stopped after 40 calls of step() (as the recovery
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
    // a WorkerGone for each worker of node 1: W1's in the step of the stop, W3's after
    // the coordinator's decisions on W1's
    const gone = trace.records.flatMap((r) => r.messages.filter((m) => m.message.type === "WorkerGone").map((m) => [r.seq, m.message.worker]));
    assert.equal(gone.length, 2);
    assert.deepEqual(gone[0], [stoppedAt, 1]);
    assert.ok(gone[1]![0]! > stoppedAt && gone[1]![1] === 3, String(gone[1]));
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
    assert.deepEqual(p.workers, [{ worker: 0, node: 0 }, { worker: 1, node: 1 }, { worker: 2, node: 0 }, { worker: 3, node: 1 }]);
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
    const lastGone = trace.records.findLast((r) => r.messages.some((m) => m.message.type === "WorkerGone"))!.seq;
    assert.ok(lastGone > stoppedAt);
    for (const r of trace.records.slice(lastGone)) assert.ok(r.owners.every((o) => o.worker % 2 === 0), `step ${r.seq}: every owner is on node 0`);
    for (const [x, h] of e.coordinator.state.owners) {
      for (const r of trace.records) {
        const want = Object.entries(h.after(r.seq) ?? {}).map(([part, w]) => ({ partitioning: x, partition: Number(part), worker: w }));
        assert.deepEqual(at(r.seq).filter((o) => o.partitioning === x), want, `step ${r.seq}`);
      }
    }
  });

  test("worker and node ids are kept apart: a record names worker 3 on node 1", () => {
    const r = trace.records.find((x) => x.worker === 3);
    assert.ok(r, "W3 ran a split");
    assert.equal(r.node, 1);
    assert.equal(r.kind, "process");
    assert.ok(trace.records.some((x) => x.worker === 2 && x.node === 0), "and W2 on node 0");
  });

  test("plain data: JSON.stringify, parsed back, is deep equal to it", () => {
    assert.deepEqual(JSON.parse(JSON.stringify(trace)), trace);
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
