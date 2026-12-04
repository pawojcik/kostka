// kostka's coordinator (engines/kostka/coordinator/coordinator.ts) alone, with no
// simulation: it gets a plan and events by hand, and what it decides is recorded.
// Its queue limit is per worker, across pipelines: a pipeline that becomes ready
// while a worker holds `queueDepth` splits of other pipelines gets nothing from it
// until a split is done.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { Database } from "../../../../src/api/database.ts";
import type { Execution } from "../../../../src/execution/engine.ts";
import { SimExecution } from "../../../../src/engines/kostka/sim.ts";
import { Coordinator, type Decision } from "../../../../src/engines/kostka/coordinator/coordinator.ts";
import type { Command } from "../../../../src/engines/kostka/protocol.ts";
import { emptyTotals } from "../../../../src/engines/kostka/coordinator/state.ts";
import { tables } from "../../../helpers/db.ts";

let db: Database;
before(async () => {
  // three small tables of one file each, and a larger one
  db = await tables({
    f: { columns: [["k", "int"]], rows: Array.from({ length: 1000 }, (_, i) => [i % 100]) },
    s1: { columns: [["k", "int"]], rows: Array.from({ length: 100 }, (_, i) => [i]) },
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
    c.on({
      type: "SplitDone", worker: 0, pipeline: 0, split: 0, attempt: 1, pieces: [], filters: [], result: null,
      unit: { start: 0, end: 1, time: emptyTotals().time, segments: [], ops: c.plan.pipelines[0]!.chain.map(() => ({ ...emptyTotals(), notes: [], state: {} })), tables: [] },
    }, 1);
    assert.equal(c.state.pipelines[0]!.now.status, "done");
    assert.deepEqual(sent(decisions.slice(before)), [[2, [2]]]);
    assert.equal(c.state.split(2).now.status, "queued");
    assert.equal(c.state.pipelines[3]!.now.status, "waiting", "the probe waits for P1 and P2");
  });

  test("with room for 3, the three pipelines each get their split at once", () => {
    const { c, decisions } = coordinator("select count(*) from f join s1 on f.k = s1.k join s2 on f.k = s2.k join s3 on f.k = s3.k", 3);
    c.start(0);
    assert.deepEqual(sent(decisions), [[0, [0]], [1, [1]], [2, [2]]]);
  });
});
