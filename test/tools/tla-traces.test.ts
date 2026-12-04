// Trace validation's side in Node (tools/tla-traces.ts), with no Java and no TLC: the
// model's steps of a run with a node stopped (one worker per node), and of one on 2
// cores (2 splits of a worker running at once), the TLA+ text of a trace module, the
// check that the runs show what they are for, the grouping of runs into modules, and
// how TLC's verdicts are read back.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { Database } from "../../src/api/database.ts";
import { SimExecution } from "../../src/engines/kostka/sim.ts";
import { exportTrace, type Trace } from "../../src/engines/kostka/trace.ts";
import {
  byPlan, coverageProblems, describeStep, fileTokenOf, modelSteps, mostRunning, parseVerdicts, parseWhy, runName, tla, traceDatabase, traceModule,
  TRACE_QUERIES, type ModelStep, type TraceRun,
} from "../../tools/tla-traces.ts";

const count = TRACE_QUERIES.find((q) => q.name === "count")!;
const join = TRACE_QUERIES.find((q) => q.name === "shuffle_join")!;

let db: Database;
before(async () => {
  db = await traceDatabase();
});

/** A run of `q`, with node `node` stopped after `after` steps (no stop for null). */
async function run(q: typeof count, after: number | null, node = 1): Promise<{ e: SimExecution; trace: Trace }> {
  const e = db.compile(q.sql, q.options).start();
  assert.ok(e instanceof SimExecution);
  if (after !== null) {
    for (let i = 0; i < after; i++) await e.step();
    e.stopNode(node);
  }
  await e.run();
  return { e, trace: exportTrace(e) };
}

const KINDS = ["stop", "ready", "dispatch", "start", "run", "receive", "check"] as const;

describe("modelSteps", () => {
  let trace: Trace;
  let steps: ModelStep[];
  before(async () => {
    ({ trace } = await run(join, 37, 0));
    steps = modelSteps(trace);
  });

  test("every kind of step, from records in order, and every record but the start has one", () => {
    for (const k of KINDS) assert.ok(steps.some((s) => s.kind === k), `a ${k} step`);
    const recs = steps.map((s) => s.rec);
    assert.deepEqual(recs, [...recs].sort((a, b) => a - b), "in the order of the records");
    const covered = new Set(recs);
    trace.records.forEach((r, i) => assert.ok(covered.has(i) || r.kind === "start", `record ${i} (${r.kind}) has a step`));
  });

  test("a split a worker ran is a Start at its record, numbered from 1, and a Run right before its event is taken or lost", () => {
    const starts = steps.filter((s) => s.kind === "start");
    assert.equal(starts.length, trace.records.filter((r) => r.kind === "process").length, "a Start for each split a worker ran");
    const runs = steps.filter((s) => s.kind === "run");
    let lostWithNode = 0;
    for (const s of runs) {
      assert.ok(s.kind === "run");
      const start = starts.find((x) => x.kind === "start" && x.worker === s.worker && x.split === s.split && x.attempt === s.attempt);
      assert.ok(start && steps.indexOf(start) < steps.indexOf(s), `split ${s.split} starts before it ends`);
      const ran = trace.records[start.rec]!;
      assert.equal(ran.kind, "process");
      const m = ran.messages.find((x) => x.message.type === "SplitDone" || x.message.type === "SplitFailed")!.message;
      assert.ok(m.type === "SplitDone" || m.type === "SplitFailed");
      assert.equal(s.split, m.split + 1);
      assert.equal(s.worker, ran.worker);
      assert.deepEqual(s.parts, m.type === "SplitDone" ? m.partitions : []);
      assert.equal(s.outcome, m.type === "SplitDone" ? "done" : "lost");
      // it ends at the record that takes its event: the next step is that Receive, or
      // the record's stop loses it
      const at = trace.records[s.rec]!;
      const next = steps[steps.indexOf(s) + 1]!;
      if (at.messages.some((x) => x.dir === "lost" && JSON.stringify(x.message) === JSON.stringify(m))) {
        assert.ok(at.stopped === s.worker, `split ${s.split} ends right before the stop that loses its event`);
        lostWithNode++;
      } else {
        assert.ok(next.kind === "receive" && next.type === m.type && next.worker === s.worker && next.split === s.split && next.attempt === s.attempt, `split ${s.split} ends right before its ${m.type} is taken`);
      }
    }
    assert.ok(runs.some((s) => s.kind === "run" && s.outcome === "lost"), "a split failed for a lost piece");
    assert.ok(lostWithNode > 0, "a split's event was lost with its node");
    assert.ok(runs.some((s) => s.kind === "run" && s.worker === 2), "worker 2 ran a split");
  });

  test("the SplitDone after which a Limit's gather holds enough is a Receive marked enough, then the check; every other Receive is not marked", async () => {
    const limit = TRACE_QUERIES.find((q) => q.name === "limit_cores")!;
    const { trace: t } = await run(limit, null);
    const all = modelSteps(t);
    const marked = all.filter((s) => s.kind === "receive" && s.enough);
    assert.equal(marked.length, 1);
    const at = marked[0]!;
    assert.ok(at.kind === "receive" && at.type === "SplitDone" && t.records[at.rec]!.kind === "enough");
    assert.ok(all.some((s) => s.rec === at.rec && s.kind === "check" && s.what === "enough"), "the record checks that the splits never sent are skipped");
    assert.ok(steps.every((s) => s.kind !== "receive" || !s.enough), "the shuffle join has no Limit");
  });

  test("a split whose event is never taken has no Run; an event taken a second time has no Run before it", () => {
    // the trace cut right after a split ran: its event is never taken
    const ran = trace.records.findIndex((r) => r.kind === "process");
    const cut = modelSteps({ ...trace, records: trace.records.slice(0, ran + 1) });
    assert.equal(cut.filter((s) => s.kind === "start").length, 1);
    assert.equal(cut.filter((s) => s.kind === "run").length, 0);
    // a record that takes a SplitDone, put in again later (as a bad trace does)
    const taken = trace.records.findIndex((r) => r.kind === "split_done");
    const again = modelSteps({ ...trace, records: [...trace.records, trace.records[taken]!] });
    const last = again.filter((s) => s.rec === trace.records.length);
    assert.ok(last[0]?.kind === "receive", "the copy is a Receive, with no Run before it: the model rejects it");
    assert.equal(again.filter((s) => s.kind === "run").length, steps.filter((s) => s.kind === "run").length);
  });

  test("on nodes with 2 cores, a worker runs 2 splits at once in the model, and never more", async () => {
    const cores = TRACE_QUERIES.find((q) => q.name === "shuffle_join_cores")!;
    const { trace: t } = await run(cores, null);
    assert.equal(t.plan.cores, 2);
    assert.equal(mostRunning(t), 2);
    assert.equal(mostRunning(trace), 1, "on 1 core, one at a time");
  });

  test("a node stopped is a StopNode before the first WorkerGone, with the events lost", () => {
    const stops = steps.filter((s) => s.kind === "stop");
    assert.equal(stops.length, 1);
    const stop = stops[0]!;
    assert.ok(stop.kind === "stop");
    assert.equal(stop.node, 0);
    const lost = trace.records[stop.rec]!.messages.filter((m) => m.dir === "lost");
    assert.equal(stop.lost.length, lost.length);
    assert.deepEqual(stop.copies, trace.records[stop.rec]!.copies.map((c) => [c.worker, c.split + 1, c.attempt, c.output.split + 1, c.output.partition]));
    const next = steps[steps.indexOf(stop) + 1]!;
    assert.ok(next.kind === "receive" && next.type === "WorkerGone" && next.worker === 0 && next.split === 0 && next.attempt === 0);
    // node 0's one worker is gone
    const gone = steps.filter((s) => s.kind === "receive" && s.type === "WorkerGone").map((s) => s.kind === "receive" ? s.worker : -1);
    assert.deepEqual(gone, [0]);
  });

  test("an AddSplits is a Dispatch per split, with where its pieces are", () => {
    const sent = trace.records.flatMap((r) => r.messages.flatMap((m) => m.message.type === "AddSplits" ? m.message.splits.map((a) => ({ a, w: m.message.worker })) : []));
    const dispatch = steps.filter((s) => s.kind === "dispatch");
    assert.equal(dispatch.length, sent.length);
    dispatch.forEach((s, i) => {
      assert.ok(s.kind === "dispatch");
      const { a, w } = sent[i]!;
      assert.equal(s.split, a.split + 1);
      assert.equal(s.attempt, a.attempt);
      assert.equal(s.worker, w);
      assert.deepEqual(new Set(s.refs.map((p) => p.join())), new Set(a.pieces.map((p) => [p.split + 1, p.partition, p.worker].join())));
    });
    assert.ok(dispatch.some((s) => s.kind === "dispatch" && s.attempt === 2), "a split sent again");
    assert.ok(dispatch.some((s) => s.kind === "dispatch" && s.whole.length > 0), "a split that reads a build side whole");
  });

  test("a pipeline ready is a Ready with its splits, numbered on from the splits before", () => {
    let made = 0;
    for (const s of steps.filter((x) => x.kind === "ready")) {
      assert.ok(s.kind === "ready");
      if (s.splits.length) assert.equal(s.first, made + 1);
      made += s.splits.length;
      for (const x of s.splits) {
        assert.equal(x.pipeline, s.pipeline);
        if (x.file) assert.ok(x.file.startsWith(`P${s.pipeline}:`) && x.reads.length === 0);
      }
    }
    const scan = steps.find((x) => x.kind === "ready" && x.splits.some((y) => y.file));
    assert.ok(scan && scan.kind === "ready");
    const source = trace.plan.pipelines[scan.pipeline]!.source;
    assert.ok(source.kind === "files");
    assert.equal(scan.splits[0]!.file, fileTokenOf(scan.pipeline, source.files[0]!));
  });

  test("the last step of each record carries the owners after it, and only that step", () => {
    trace.records.forEach((r, i) => {
      const mine = steps.filter((s) => s.rec === i);
      mine.forEach((s, j) => assert.equal(s.owners !== undefined, j === mine.length - 1, `record ${i}, step ${j}`));
      const last = mine[mine.length - 1];
      if (last) assert.deepEqual(last.owners, r.owners.map((o) => [o.partitioning, o.partition, o.worker]));
    });
  });

  test("pipelines done and the query done are checks, with the buffers released", () => {
    const checks = steps.filter((s) => s.kind === "check");
    assert.equal(checks.filter((s) => s.kind === "check" && s.what === "done").length, 1);
    const released = checks.filter((s) => s.kind === "check" && s.released.length > 0);
    assert.ok(released.length > 0, "a pipeline done released a buffer");
    for (const s of released) assert.ok(s.kind === "check" && s.releasedTo.every((w) => trace.plan.workers[w]!.node !== 0), "released on the workers up: not node 0's");
  });

  test("a record the model has no step for is refused, naming it", () => {
    const odd = { ...trace, records: [{ ...trace.records[1]!, kind: "something" }] };
    assert.throws(() => modelSteps(odd), /record 0 \(.*\) is a step of a kind trace validation does not know: something/);
  });
});

describe("tla", () => {
  test("numbers, strings with quotes, booleans, names, sets, sequences, records and functions", () => {
    assert.equal(tla(3), "3");
    assert.equal(tla("a \"b\" \\c"), "\"a \\\"b\\\" \\\\c\"");
    assert.equal(tla(true), "TRUE");
    assert.equal(tla({ name: "NoBuffer" }), "NoBuffer");
    assert.equal(tla({ set: [1, 2] }), "{1, 2}");
    assert.equal(tla({ seq: [] }), "<<>>");
    assert.equal(tla({ rec: { a: 1, b: { seq: ["x"] } } }), "[a |-> 1, b |-> <<\"x\">>]");
    assert.equal(tla({ fn: [[0, 1], [1, 0]] }), "(0 :> 1) @@ (1 :> 0)");
    assert.throws(() => tla(0.5), /integers only/);
    assert.throws(() => tla({ rec: {} }), /at least one field/);
  });
});

describe("traceModule", () => {
  test("the plan as constants and the traces as TTraces, with a configuration that replaces Outs", async () => {
    const { trace } = await run(count, 3);
    const { tla: text, cfg } = traceModule("Trace_x", trace, [{ name: "count, node 1 stopped after 3 steps", steps: modelSteps(trace) }], 1);
    assert.match(text, /^---- MODULE Trace_x ----\n/);
    assert.match(text, /EXTENDS KostkaTrace/);
    assert.match(text, /TWorkers == \{0, 1\}/);
    assert.doesNotMatch(text + cfg, /NodeOf/);
    assert.match(text, /\\\* 1: count, node 1 stopped after 3 steps/);
    assert.match(text, /\[kind \|-> "stop", rec \|-> \d+, node \|-> 1, lost \|-> /);
    assert.match(text, /\n====\n$/);
    assert.match(text, /\[kind \|-> "stop", rec \|-> \d+, node \|-> 1, lost \|-> [^\]]*, copies \|-> \{/);
    for (const line of ["Outs <- TraceOuts", "OwnerChoices <- TraceOwnerChoices", "PrefetchChoices <- TracePrefetchChoices", "Traces <- TTraces", "MaxStops = 1", "Cores = 1", "QueueDepth = 2", "CoresBounded", "INIT TraceInit", "NEXT TraceNext", "CHECK_DEADLOCK FALSE"]) assert.ok(cfg.includes(line), line);
    // the cores and the queue depth are the trace's
    const two = traceModule("Trace_x", { ...trace, plan: { ...trace.plan, cores: 2, queueDepth: 4 } }, [], 1).cfg;
    assert.ok(two.includes("Cores = 2") && two.includes("QueueDepth = 4"));
    assert.throws(() => traceModule("Trace-x", trace, [], 1), /a module name is a word/);
    // the model has one worker per node, worker w on node w
    const placed = { ...trace, plan: { ...trace.plan, workers: [{ worker: 0, node: 0 }, { worker: 1, node: 0 }] } };
    assert.throws(() => traceModule("Trace_x", placed, [], 1), /worker 1 of the trace is on node 0: the model has one worker per node/);
  });
});

describe("coverageProblems and byPlan", () => {
  let runs: TraceRun[];
  before(async () => {
    const plain = await run(count, null);
    const stopped = await run(count, 3);
    // on 2 cores, stopped after a split of W0 prefetched a piece on node 1
    const cores = await run(TRACE_QUERIES.find((q) => q.name === "shuffle_join_cores")!, 45);
    runs = [
      { query: "count", stop: null, trace: plain.trace },
      { query: "count", stop: { afterSteps: 3, node: 1 }, trace: stopped.trace },
      { query: "shuffle_join_cores", stop: { afterSteps: 45, node: 1 }, trace: cores.trace },
    ];
  });

  test("runs with a stop, a split sent again, 2 splits at once and a prefetched piece show what they are for", () => {
    assert.deepEqual(coverageProblems(runs, [count]), []);
  });

  test("with the stops turned off, the runs do not, and it says why", () => {
    const noStops = runs.filter((r) => r.stop === null);
    assert.deepEqual(coverageProblems(noStops, [count]), [
      "no run of count has a stopped node", "no split was sent again (attempt 2) in any run", "no worker ran two splits at once in any run",
      "no stop came after a queued split had prefetched a piece on the stopped node",
    ]);
    // a query with no stops needs no stopped run
    assert.deepEqual(coverageProblems(runs, [{ ...count, stops: false }]), []);
    // without the run on 2 cores
    assert.deepEqual(coverageProblems(runs.slice(0, 2), [count]), ["no worker ran two splits at once in any run", "no stop came after a queued split had prefetched a piece on the stopped node"]);
  });

  test("runs of a query go in modules of at most perModule runs; runs of other queries apart", () => {
    const other = { ...runs[0]!, query: "other" };
    const groups = byPlan([runs[0]!, runs[1]!, other, runs[0]!], 2);
    assert.deepEqual(groups.map((g) => g.map((r) => r.query)), [["count", "count"], ["other"], ["count"]]);
    assert.equal(runName(runs[1]!), "count, node 1 stopped after 3 steps");
    assert.equal(runName(runs[0]!), "count, no stop");
  });
});

describe("parseVerdicts, parseWhy and describeStep", () => {
  test("accepted, or rejected at the step after the furthest one taken", () => {
    const out = [
      "Progress(2) at ...",
      "<<\"took\", 1, 1>>",
      "<<\"took\", 1, 2>>",
      "<<\"accepted\", 1>>",
      "<<\"took\", 2, 1>>",
      "<<\"took\", 2, 8>>",
      "<<\"took\", 2, 4>>",
      "<<\"took\", 3, 3>>",
      "<<\"accepted\", 3>>",
      "",
      "Model checking completed. No error has been found.",
    ].join("\n");
    const v = parseVerdicts(out, 4);
    assert.deepEqual(v.get(1), { accepted: true });
    assert.deepEqual(v.get(2), { accepted: false, step: 9 });
    assert.deepEqual(v.get(3), { accepted: true });
    assert.deepEqual(v.get(4), { accepted: false, step: 1 }, "a trace that took no step is rejected at its first");
    assert.equal(v.size, 4);
  });

  test("what the model had at a step marked diagnose, also when TLC wrapped it", () => {
    const out = [
      "<<\"took\", 1, 1>>",
      "<<\"why\", 1, 2, [query |-> \"running\",",
      "   pipelines |-> <<\"done\">>]>>",
      "Model checking completed. No error has been found.",
    ].join("\n");
    assert.equal(parseWhy(out), "[query |-> \"running\", pipelines |-> <<\"done\">>]");
    assert.equal(parseWhy("<<\"took\", 1, 1>>"), null);
    // a long value: TLC puts each part of the tuple on its own line
    const wrapped = ["<< \"why\",", "   1,", "   70,", "   [ split |-> 23,", "     up |-> \"up\" ] >>", "Model checking completed."].join("\n");
    assert.equal(parseWhy(wrapped), "[ split |-> 23, up |-> \"up\" ]");
    assert.deepEqual(parseVerdicts("<< \"took\",\n   1,\n   4 >>", 1).get(1), { accepted: false, step: 5 });
  });

  test("a step marked diagnose says so in the module, and only that step", async () => {
    const { trace } = await run(count, 3);
    const steps = modelSteps(trace).slice(0, 3);
    const { tla: text } = traceModule("Trace_x", trace, [{ name: "x", steps, diagnose: true }], 1);
    assert.equal(text.match(/diagnose \|-> TRUE/g)?.length, 1);
    assert.equal(text.match(/diagnose \|-> FALSE/g)?.length, 2);
  });

  test("names each kind of step with the model's action and the code's numbers", () => {
    assert.equal(describeStep({ kind: "dispatch", rec: 1, split: 4, worker: 2, attempt: 2, refs: [], whole: [] }), "Dispatch or Move: split 4 (the code's 3), attempt 2, to W2");
    assert.equal(describeStep({ kind: "receive", rec: 1, type: "WorkerGone", worker: 1, split: 0, attempt: 0, enough: false }), "Receive: WorkerGone of W1");
    assert.equal(describeStep({ kind: "receive", rec: 1, type: "SplitDone", worker: 1, split: 2, attempt: 1, enough: false }), "Receive: SplitDone of split 2 (the code's 1), attempt 1, from W1");
    assert.equal(describeStep({ kind: "stop", rec: 1, node: 1, lost: [], copies: [] }), "StopNode(1)");
    assert.equal(describeStep({ kind: "check", rec: 1, what: "done", pipeline: -1, released: [], releasedTo: [] }), "a check that the query is done");
    assert.equal(describeStep({ kind: "start", rec: 1, worker: 3, split: 1, attempt: 1 }), "Start: a core of W3 starts split 1 (the code's 0), attempt 1");
    assert.match(describeStep({ kind: "run", rec: 1, worker: 3, pipeline: 0, split: 1, attempt: 1, outcome: "lost", parts: [] }), /^Finish: W3 runs split 1 \(the code's 0\) of P0, attempt 1, and it ends lost$/);
    assert.equal(describeStep({ kind: "ready", rec: 1, pipeline: 2, first: 5, splits: [] }), "Ready(P2) with 0 splits from split 5");
  });
});
