// kostka's coordinator (engines/kostka/coordinator/coordinator.ts) alone, with no
// simulation: it gets a plan and events by hand, and what it decides is recorded.
// Its queue limit is per worker, across pipelines: a pipeline that becomes ready
// while a worker holds `queueDepth` splits of other pipelines gets nothing from it
// until a split is done. A Limit's gather that holds enough skips the producer's
// splits never sent, at the SplitDone that made it enough and before that split's
// place is given out; a split sent before still runs.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { Database } from "../../../../src/api/database.ts";
import type { Execution } from "../../../../src/execution/engine.ts";
import { SimExecution } from "../../../../src/engines/kostka/sim.ts";
import { Coordinator, type Decision } from "../../../../src/engines/kostka/coordinator/coordinator.ts";
import type { Command, WorkerEvent } from "../../../../src/engines/kostka/protocol.ts";
import { emptyTotals } from "../../../../src/engines/kostka/coordinator/state.ts";
import { tables } from "../../../helpers/db.ts";

let db: Database;
before(async () => {
  // three small tables of one file each, and a larger one
  db = await tables({
    f: { columns: [["k", "int"]], rows: Array.from({ length: 1000 }, (_, i) => [i % 100]) },
    s1: { columns: [["k", "int"]], rows: Array.from({ length: 100 }, (_, i) => [i]) },
    s4: { columns: [["k", "int"]], rows: Array.from({ length: 1000 }, (_, i) => [i]) },
    s2: { columns: [["k", "int"]], rows: Array.from({ length: 100 }, (_, i) => [i]) },
    s3: { columns: [["k", "int"]], rows: Array.from({ length: 100 }, (_, i) => [i]) },
  }, 250);
});

function kostka(e: Execution): SimExecution {
  assert.ok(e instanceof SimExecution, "a kostka execution");
  return e;
}

/** A coordinator for one worker that may hold `queueDepth` splits, and the decisions
 * it made. */
function coordinator(sql: string, queueDepth: number): { c: Coordinator; decisions: Decision[] } {
  const e = kostka(db.compile(sql, { cluster: { nodes: 1 }, planner: { joinStrategy: "broadcast" } }).start());
  const decisions: Decision[] = [];
  const c = new Coordinator(e.plan, { workers: 1, splitRows: e.cluster.config.splitRows, queueDepth }, {
    decide: (d) => void decisions.push(d),
    seq: () => decisions.length,
  });
  return { c, decisions };
}

/** A SplitDone of `split` (attempt 1) on W0, with the pieces it wrote. */
function done(c: Coordinator, pipeline: number, split: number, pieces: SplitDonePieces = []) {
  return {
    type: "SplitDone" as const, worker: 0, pipeline, split, attempt: 1, pieces, filters: [], result: null,
    unit: { start: 0, end: 1, time: emptyTotals().time, segments: [], ops: c.plan.pipelines[pipeline]!.chain.map(() => ({ ...emptyTotals(), notes: [], state: {} })), tables: [] },
  };
}
type SplitDonePieces = Extract<WorkerEvent, { type: "SplitDone" }>["pieces"];

/** The AddSplits sent: [pipeline, split ids]. */
const sent = (ds: readonly Decision[]): [number, number[]][] =>
  ds.flatMap((d) => d.commands).flatMap((x: Command) => (x.type === "AddSplits" ? [[x.pipeline, x.splits.map((s) => s.split.id)] as [number, number[]]] : []));

describe("kostka's coordinator: at most queueDepth splits per worker, of every pipeline", () => {
  test("a third pipeline that becomes ready while the worker holds 2 splits gets its place when one is done", () => {
    // P0, P1 and P2 scan s3, s2 and s1 (one file each) for the broadcast joins; P3
    // probes them, and waits for all three
    const { c, decisions } = coordinator("select count(*) from f join s1 on f.k = s1.k join s2 on f.k = s2.k join s3 on f.k = s3.k", 2);
    const builds = c.plan.pipelines.filter((p) => p.source.reading().kind === "files" && p.dependsOn.length === 0).map((p) => p.index);
    assert.deepEqual(builds, [0, 1, 2]);
    c.start(0);
    // all three became ready at once; the worker's two places go to the first two, in
    // the order they became ready (then by number)
    assert.deepEqual(c.state.pipelines.slice(0, 3).map((ps) => ps.now.status), ["running", "running", "running"]);
    assert.deepEqual(sent(decisions), [[0, [0]], [1, [1]]]);
    assert.equal(c.state.split(2).now.status, "pending", "P2's split waits: W0 is full");
    assert.match(decisions.at(-1)!.text, /W0 holds 2 of its 2 splits at most \(1 of P1\)/);

    // split 0 of P0 is done: P0 is done, and its place goes to P2
    const before = decisions.length;
    c.on(done(c, 0, 0), 1);
    assert.equal(c.state.pipelines[0]!.now.status, "done");
    assert.deepEqual(sent(decisions.slice(before)), [[2, [2]]]);
    assert.equal(c.state.split(2).now.status, "queued");
    assert.equal(c.state.pipelines[3]!.now.status, "waiting", "the probe waits for P1 and P2");
  });

  test("the room goes to the pipelines in the order they became ready, not by their number", () => {
    // P0 pre-aggregates s2 (one file) and P1 merges it; P2 scans s4 (4 files) for the
    // broadcast join; P3 probes it. P0 and P2 are ready at the start; P1 only when
    // P0 is done, after P2, though its number is lower.
    const sql = "select a.k, a.n, b.m from (select f.k, count(*) n from f join s4 on f.k = s4.k group by f.k) a join (select k, count(*) m from s2 group by k) b on a.k = b.k";
    const { c, decisions } = coordinator(sql, 2);
    const reads = (i: number) => { const r = c.plan.pipelines[i]!.source.reading(); return r.kind === "files" ? r.files.length : r.buffer.producer; };
    assert.deepEqual([reads(0), c.plan.pipelines[1]!.dependsOn, reads(2), c.plan.pipelines[2]!.dependsOn], [1, [0], 4, []]);
    c.start(0);
    // P0's split and one of P2's fill the worker
    assert.deepEqual(sent(decisions), [[0, [0]], [2, [1]]]);
    // P0's split is done, with a piece in its output: P0 is done and P1 becomes
    // ready, while the worker still holds P2's split
    const out = c.plan.pipelines[0]!.sink.writes()!;
    const before = decisions.length;
    c.on(done(c, 0, 0, [{ id: 1, buffer: out.index, partition: 0, worker: 0, split: 0, rows: 10, bytes: 100 }]), 1);
    assert.equal(c.state.pipelines[1]!.now.status, "running");
    assert.ok(c.state.pipelines[1]!.splits.some((s) => s.now.status === "pending"), "P1 has a split to give");
    // the freed place goes to P2, ready first; P1 waits though its number is lower
    assert.deepEqual(sent(decisions.slice(before)), [[2, [2]]]);
    // P2's split is done: its place goes to P2 again (the pipeline of the split done
    // first); then P2's last split
    const next = decisions.length;
    c.on(done(c, 2, 1, []), 2);
    assert.deepEqual(sent(decisions.slice(next)), [[2, [3]]]);
  });

  test("with room for 3, the three pipelines each get their split at once", () => {
    const { c, decisions } = coordinator("select count(*) from f join s1 on f.k = s1.k join s2 on f.k = s2.k join s3 on f.k = s3.k", 3);
    c.start(0);
    assert.deepEqual(sent(decisions), [[0, [0]], [1, [1]], [2, [2]]]);
  });
});

describe("kostka's coordinator: a Limit's gather that holds enough", () => {
  /** The Limit of 25 rows over f's 4 files: P0 scans them into the gather. */
  function limit() {
    const { c, decisions } = coordinator("select k from f limit 25", 2);
    const out = c.plan.pipelines[0]!.sink.writes();
    assert.ok(out && out.enough === 25, "P0 writes the Limit's gather");
    const piece = (split: number, rows: number) => ({ id: split, buffer: out.index, partition: 0, worker: 0, split, rows, bytes: rows * 8 });
    c.start(0);
    assert.deepEqual(sent(decisions), [[0, [0, 1]]], "W0 holds 2 of P0's 4 splits");
    return { c, decisions, piece };
  }

  test("a SplitDone short of enough skips nothing, and refills the worker", () => {
    const { c, decisions, piece } = limit();
    const before = decisions.length;
    c.on(done(c, 0, 0, [piece(0, 10)]), 1);
    assert.deepEqual(decisions.slice(before).map((d) => d.kind), ["split_done"]);
    assert.deepEqual(sent(decisions.slice(before)), [[0, [2]]]);
    assert.ok(c.state.pipelines[0]!.splits.every((s) => s.now.status !== "skipped"));
  });

  test("the SplitDone that makes it enough skips the splits never sent, in its own step and before the refill: no split is sent; a split sent before still runs", () => {
    const { c, decisions, piece } = limit();
    // split 0 fails for a lost piece: it goes back to pending and is sent again
    // (attempt 2), taking the place it freed
    c.on({ type: "SplitFailed", worker: 0, pipeline: 0, split: 0, attempt: 1, error: "PieceLostError: gone", name: "PieceLostError", lost: { worker: 0, piece: 9 } }, 1);
    assert.deepEqual([c.state.split(0).now.status, c.state.split(0).now.attempt], ["queued", 2]);
    const before = decisions.length;
    c.on(done(c, 0, 1, [piece(1, 30)]), 2);
    const made = decisions.slice(before);
    assert.equal(made[0]!.kind, "enough", "one step takes the SplitDone and skips");
    assert.match(made[0]!.text, /W0 reported split 1 of P0 done: .*B\d+ holds 30 rows, enough for the Limit of 25: the coordinator skips P0's 2 pending splits never sent/);
    assert.deepEqual(sent(made), [], "the place split 1 freed goes to none of the skipped splits");
    assert.deepEqual([2, 3].map((i) => c.state.split(i).now.status), ["skipped", "skipped"]);
    assert.equal(c.state.split(0).now.status, "queued", "the split sent before still runs");
  });
});
