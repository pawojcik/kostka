// Trace validation's side in Node, for tools/tla.mjs (`npm run tla -- --traces`): it
// runs real queries on the simulated cluster, exports each run's trace
// (src/engines/kostka/trace.ts), turns it into the steps of the model
// (tla/KostkaProtocol.tla), and writes those as a TLA+ module that tla/KostkaTrace.tla
// follows, one step at a time. It also reads TLC's verdicts back.
//
// - `runTraces` runs the queries of TRACE_QUERIES: each once with no stop, and (for
//   those with stops) once per stop of a node after every third step, as the recovery
//   test in test/engines/kostka/execution.test.ts does, with one worker per node.
// - `coverageProblems` says what the runs fail to show: a run with a stopped node for
//   each query that has stops, a split that ran again (attempt 2), a worker that ran 2
//   splits at once, and a stop that found a piece prefetched.
// - `modelSteps` maps a trace's records to the model's steps. A split a worker ran is a
//   Start at its record, and a Finish (a "run" step) right before the record that
//   takes its event or the stop that loses it; a node stopped is a StopNode, with the
//   copies prefetched from it; a coordinator decision is a Receive of the event it
//   handled, then a Dispatch (or Move) per split its AddSplits sent; a pipeline made
//   ready is a Ready with the splits made; a pipeline or the query done is a check of
//   the model's state. The last step of a record also checks the partition owners.
//   Splits are numbered from 1 in the model (a TLA+ sequence), so split s of the code
//   is s + 1 there; a file's token is its pipeline and path.
// - `traceModule` writes the plan as the model's constants and the traces' steps as a
//   sequence of sequences of records (`Trace_<name>.tla` and its .cfg).
// - `parseVerdicts` reads what KostkaTrace prints for each trace: accepted, or rejected
//   at step l, with what the model had then.
//
// Bad traces (tla/bad-traces/*.ts) are runs edited into ones the model must reject:
// each says which run it edits, how, and at which record the model must reject it.

import type { Database } from "../src/api/database.ts";
import type { QueryOptions } from "../src/api/query.ts";
import { SimExecution } from "../src/engines/kostka/sim.ts";
import { exportTrace, type Trace, type TraceMessage, type TracePiece, type TraceRecord } from "../src/engines/kostka/trace.ts";
import { openDatabase } from "../src/node.ts";

/** A query whose runs are checked against the model. */
export interface TraceQuery {
  /** Its name in the module (`Trace_<name>`) and in the output. */
  readonly name: string;
  readonly sql: string;
  readonly options: QueryOptions;
  /** Whether it also runs with a node stopped after every third step. */
  readonly stops: boolean;
}

/** A node stops after 0, 3, 6... steps (calls of step()), one run each. */
const STOP_EVERY_STEPS = 3;
/** More steps than this is a run that never ends. */
const MAX_STEPS = 100_000;

/** The 3 queries of the recovery test, 2 queries on nodes of 2 cores, and the runtime
 * filter query of test/engines/kostka/execution.test.ts. */
export const TRACE_QUERIES: readonly TraceQuery[] = [
  {
    name: "shuffle_join", sql: "select name, sum(v), count(*) from f join d on f.k = d.k group by name", stops: true,
    options: { cluster: { nodes: 3, cpu: "model", batchRows: 64, splitRows: 300 }, settings: { joinStrategy: "shuffle", shufflePartitions: 4 } },
  },
  {
    name: "broadcast_limit", sql: "select name, sum(v) from f join d on f.k = d.k group by name order by 2 desc limit 7", stops: true,
    options: { cluster: { nodes: 2, cpu: "model" }, settings: { joinStrategy: "broadcast" } },
  },
  {
    name: "count", sql: "select count(*) from f", stops: true,
    options: { cluster: { nodes: 2, cpu: "model" }, settings: {} },
  },
  // on nodes with 2 cores: a worker runs 2 splits at once and holds 4, and reads
  // ahead the pieces its queued splits read. The join has no IO cost, so a prefetch
  // has read its pieces before the next thing happens, and some stops find a copy
  // (with IO, a prefetch's reads end later than the stop that comes next). The scan's
  // Limit has a gather that stops at enough rows, with stops.
  {
    name: "shuffle_join_cores", sql: "select name, sum(v), count(*) from f join d on f.k = d.k group by name", stops: true,
    options: { cluster: { nodes: 2, cores: 2, io: "none", cpu: "model", batchRows: 64, splitRows: 300 }, settings: { joinStrategy: "shuffle", shufflePartitions: 4 } },
  },
  {
    name: "limit_cores", sql: "select k, v from f where v > 100 limit 30", stops: true,
    options: { cluster: { nodes: 2, cores: 2, cpu: "model" }, settings: {} },
  },
  {
    name: "runtime_filter", sql: "select count(*) from f join d on f.k = d.k where d.name = 'name-3'", stops: false,
    options: { cluster: { nodes: 2 }, settings: {} },
  },
];

/** The tables of test/engines/kostka/execution.test.ts that the queries read, 250 rows
 * a file: f has 16 files, d has 2. */
export async function traceDatabase(): Promise<Database> {
  const db = openDatabase();
  db.fileRows = 250;
  await db.createTable("f", [["k", "int"], ["v", "float"], ["s", "string"]]);
  await db.append("f", Array.from({ length: 4000 }, (_, i) => [i % 500, i * 0.5, `s${i % 13}`]));
  await db.createTable("d", [["k", "int"], ["name", "string"]]);
  await db.append("d", Array.from({ length: 500 }, (_, i) => [i, `name-${i}`]));
  return db;
}

/** A node stopped after `afterSteps` calls of step(). */
export interface TraceStop {
  readonly afterSteps: number;
  readonly node: number;
}

/** A run of a query, and its trace. */
export interface TraceRun {
  readonly query: string;
  readonly stop: TraceStop | null;
  readonly trace: Trace;
}

/** How a run is named in the output: `shuffle_join, node 1 stopped after 30 steps`. */
export const runName = (r: { readonly query: string; readonly stop: TraceStop | null }): string =>
  `${r.query}, ${r.stop ? `node ${r.stop.node} stopped after ${r.stop.afterSteps} steps` : "no stop"}`;

function kostka(e: unknown): SimExecution {
  if (!(e instanceof SimExecution)) throw new Error("trace validation needs kostka's engine (SimExecution)");
  return e;
}

/** Runs `q` to the end, with node `stop.node` stopped after `stop.afterSteps` steps. */
export async function runOnce(db: Database, q: TraceQuery, stop: TraceStop | null): Promise<TraceRun> {
  const e = kostka(db.compile(q.sql, q.options).start());
  let steps = 0;
  const step = async () => {
    if (++steps > MAX_STEPS) throw new Error(`${q.name} was not done after ${MAX_STEPS} steps`);
    await e.step();
  };
  if (stop) {
    for (let i = 0; i < stop.afterSteps; i++) await step();
    if (e.done) throw new Error(`${runName({ query: q.name, stop })}: the query was done before the stop`);
    e.stopNode(stop.node);
  }
  while (!e.done) await step();
  return { query: q.name, stop, trace: exportTrace(e) };
}

/** Every run of the queries: each with no stop, and, for a query with stops, with node
 * `at % 2` stopped after `at` steps, for every third `at` before the query is done. */
export async function runTraces(db: Database, queries: readonly TraceQuery[]): Promise<TraceRun[]> {
  const runs: TraceRun[] = [];
  for (const q of queries) {
    const plain = await runOnce(db, q, null);
    runs.push(plain);
    if (!q.stops) continue;
    // the calls of step() a run with no stop takes: a stop must come before the end
    const e = kostka(db.compile(q.sql, q.options).start());
    let steps = 0;
    while (!e.done) {
      if (++steps > MAX_STEPS) throw new Error(`${q.name} was not done after ${MAX_STEPS} steps`);
      await e.step();
    }
    for (let at = 0; at < steps; at += STOP_EVERY_STEPS) runs.push(await runOnce(db, q, { afterSteps: at, node: at % 2 }));
  }
  return runs;
}

/** The most splits one worker runs at once in the model's steps of a trace. */
export function mostRunning(trace: Trace): number {
  const running = new Map<number, number>();
  let most = 0;
  for (const s of modelSteps(trace)) {
    if (s.kind === "start") running.set(s.worker, (running.get(s.worker) ?? 0) + 1);
    else if (s.kind === "run") running.set(s.worker, (running.get(s.worker) ?? 0) - 1);
    most = Math.max(most, ...running.values());
  }
  return most;
}

/** What the runs fail to show: each query with stops has a run with a stopped node;
 * some split was sent again (attempt 2); a worker ran two splits at once; and a stop
 * came after a queued split of another worker had prefetched a piece on the stopped
 * node. Empty when they show it all. */
export function coverageProblems(runs: readonly TraceRun[], queries: readonly TraceQuery[]): string[] {
  const problems: string[] = [];
  for (const q of queries.filter((x) => x.stops)) {
    if (!runs.some((r) => r.query === q.name && r.stop !== null)) problems.push(`no run of ${q.name} has a stopped node`);
  }
  const again = runs.some((r) => r.trace.records.some((rec) => rec.messages.some((m) => m.message.type === "AddSplits" && m.message.splits.some((s) => s.attempt >= 2))));
  if (!again) problems.push("no split was sent again (attempt 2) in any run");
  if (!runs.some((r) => mostRunning(r.trace) >= 2)) problems.push("no worker ran two splits at once in any run");
  if (!runs.some((r) => r.trace.records.some((rec) => rec.copies.length > 0))) problems.push("no stop came after a queued split had prefetched a piece on the stopped node");
  return problems;
}

// --- the model's steps ------------------------------------------------------------

/** Where a piece is: <<split, partition, worker>>, with the model's split number. */
export type Place = readonly [number, number, number];
/** An event as the model names it: <<type, worker, split, attempt>>. */
export type EventKey = readonly [string, number, number, number];
/** A copy a queued split had at a stop of the output it reads: <<worker, split,
 * attempt, output's split, output's partition>>, with the model's split numbers. */
export type Copy = readonly [number, number, number, number, number];
/** A partition owner: <<partitioning, partition, worker>>. */
export type OwnerTriple = readonly [number, number, number];

/** A split made, as the model's NewSplit: a file token, or the outputs it reads. */
export interface ModelSplit {
  readonly pipeline: number;
  readonly file: string;
  readonly partition: number;
  readonly reads: readonly (readonly [number, number])[];
}

interface StepBase {
  /** The record it comes from: its index in the trace's records. */
  readonly rec: number;
  /** On a record's last step: the partition owners after the record. */
  readonly owners?: readonly OwnerTriple[];
}

/** A step of the model, with the choices the code made (tla/KostkaTrace.tla). */
export type ModelStep = StepBase & (
  | { readonly kind: "stop"; readonly node: number; readonly lost: readonly EventKey[]; readonly copies: readonly Copy[] }
  | { readonly kind: "ready"; readonly pipeline: number; readonly first: number; readonly splits: readonly ModelSplit[] }
  | { readonly kind: "dispatch"; readonly split: number; readonly worker: number; readonly attempt: number; readonly refs: readonly Place[]; readonly whole: readonly Place[] }
  | { readonly kind: "start"; readonly worker: number; readonly split: number; readonly attempt: number }
  | { readonly kind: "run"; readonly worker: number; readonly pipeline: number; readonly split: number; readonly attempt: number; readonly outcome: "done" | "lost" | "error"; readonly parts: readonly number[] }
  | {
      readonly kind: "receive"; readonly type: "SplitDone" | "SplitFailed" | "WorkerGone"; readonly worker: number; readonly split: number; readonly attempt: number;
      /** A SplitDone after which the code found that a Limit's gather holds enough
       * rows, and skipped the splits never sent (the record is an "enough"). */
      readonly enough: boolean;
    }
  | { readonly kind: "check"; readonly what: "pipeline_done" | "enough" | "done" | "failed"; readonly pipeline: number; readonly released: readonly number[]; readonly releasedTo: readonly number[] }
);

/** A file's token in the model: its pipeline and path. */
export const fileTokenOf = (pipeline: number, path: string): string => `P${pipeline}:${path}`;

/** The model's number of split `s` of the code. */
const id = (s: number): number => s + 1;

const place = (p: TracePiece): Place => [id(p.split), p.partition, p.worker];

/** Places as a set: each once, in a fixed order. */
function places(ps: readonly TracePiece[]): Place[] {
  const seen = new Map<string, Place>();
  for (const p of ps) seen.set(`${p.split}:${p.partition}:${p.worker}`, place(p));
  return [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

/** An event's key in the model. */
function eventKey(m: TraceMessage): EventKey {
  switch (m.type) {
    case "SplitDone":
    case "SplitFailed":
      return [m.type, m.worker, id(m.split), m.attempt];
    case "WorkerGone":
      return [m.type, m.worker, 0, 0];
    case "AddSplits":
    case "ReleaseBuffer":
      throw new Error(`a ${m.type} is a command, not an event`);
    default: {
      const never: never = m;
      throw new Error(`a message of an unknown type: ${JSON.stringify(never)}`);
    }
  }
}

/** The event a split a worker ran sent: the one event of its record. */
function ranEvent(r: TraceRecord, rec: number): Extract<TraceMessage, { type: "SplitDone" | "SplitFailed" }> {
  const sent = r.messages.filter((m) => m.dir === "event");
  const m = sent[0]?.message;
  if (sent.length !== 1 || !m || (m.type !== "SplitDone" && m.type !== "SplitFailed")) {
    throw new Error(`record ${rec} (${r.text}) is a split a worker ran, and has ${sent.length} events, not one SplitDone or SplitFailed`);
  }
  return m;
}

/** A split's run ends (the model's Finish, or RunFails) where its event is taken:
 * right before the record whose decision handles it, or before the stop that loses
 * it. Until then it runs on a core of its worker. */
type Ends = Map<string, Extract<ModelStep, { kind: "run" }>>;

/** The steps of record `r` (at index `rec` of its trace), before the owners check.
 * `ends` are the runs that end with an event, by the event's key. */
function stepsOf(r: TraceRecord, rec: number, ends: Ends): ModelStep[] {
  const steps: ModelStep[] = [];
  /** The end of the run that sent event `m`, at this record. An event no run is
   * left to send (a run of the code never takes one; a bad trace may, such as a copy
   * of an event taken before) gets no Finish: the model rejects its Receive, since
   * the event is not in the inbox. */
  const end = (m: TraceMessage) => {
    const key = eventKey(m).join();
    const run = ends.get(key);
    if (!run) return;
    ends.delete(key);
    steps.push({ ...run, rec });
  };
  if (r.stopped !== null) {
    const lost = r.messages.filter((m) => m.dir === "lost");
    for (const m of lost) end(m.message);
    const copies = r.copies.map((c): Copy => [c.worker, id(c.split), c.attempt, id(c.output.split), c.output.partition]);
    steps.push({ kind: "stop", rec, node: r.stopped, lost: lost.map((m) => eventKey(m.message)), copies });
  }
  if (r.kind === "start") return steps;
  if (r.kind === "process") {
    const m = ranEvent(r, rec);
    steps.push({ kind: "start", rec, worker: m.worker, split: id(m.split), attempt: m.attempt });
    return steps;
  }
  if (r.kind === "plan") {
    if (r.pipeline === null) throw new Error(`record ${rec} (${r.text}) makes a pipeline ready, and names none`);
    const splits = r.made.map((s): ModelSplit => s.kind === "file"
      ? { pipeline: s.pipeline, file: fileTokenOf(s.pipeline, s.path), partition: 0, reads: [] }
      : { pipeline: s.pipeline, file: "", partition: s.partition, reads: s.reads.map((o) => [id(o.split), o.partition] as const) });
    const first = r.made[0] ? id(r.made[0].split) : 0;
    r.made.forEach((s, i) => {
      if (id(s.split) !== first + i) throw new Error(`record ${rec} (${r.text}) makes splits that are not numbered in turn: ${r.made.map((x) => x.split).join(", ")}`);
    });
    steps.push({ kind: "ready", rec, pipeline: r.pipeline, first: r.made.length ? first : 0, splits });
    return steps;
  }
  // a coordinator decision: the event it handled, if any, comes first in its messages
  const handled = r.messages.filter((m) => m.dir === "event");
  if (handled.length > 1) throw new Error(`record ${rec} (${r.text}) handles ${handled.length} events; a decision handles one at most`);
  const e = handled[0];
  if (e) {
    const [type, worker, split, attempt] = eventKey(e.message);
    if (type !== "SplitDone" && type !== "SplitFailed" && type !== "WorkerGone") throw new Error(`record ${rec} handles a ${type}`);
    if (type !== "WorkerGone") end(e.message);
    steps.push({ kind: "receive", rec, type, worker, split, attempt, enough: r.kind === "enough" });
  }
  const released: number[] = [], releasedTo = new Set<number>();
  for (const { dir, message: c } of r.messages) {
    if (dir !== "command") continue;
    if (c.type === "AddSplits") {
      for (const a of c.splits) {
        steps.push({ kind: "dispatch", rec, split: id(a.split), worker: c.worker, attempt: a.attempt, refs: places(a.pieces), whole: places(a.inputs.flatMap((i) => i.pieces)) });
      }
    } else if (c.type === "ReleaseBuffer") {
      if (!released.includes(c.buffer)) released.push(c.buffer);
      releasedTo.add(c.worker);
    }
  }
  switch (r.kind) {
    case "pipeline_done":
    case "enough":
      if (r.pipeline === null) throw new Error(`record ${rec} (${r.text}) names no pipeline`);
      steps.push({ kind: "check", rec, what: r.kind, pipeline: r.pipeline, released: released.sort((a, b) => a - b), releasedTo: [...releasedTo].sort((a, b) => a - b) });
      break;
    case "done":
    case "failed":
      steps.push({ kind: "check", rec, what: r.kind, pipeline: -1, released: [], releasedTo: [] });
      break;
    case "assign":
    case "split_done":
    case "split_failed":
    case "worker_gone":
      break;
    default:
      throw new Error(`record ${rec} (${r.text}) is a step of a kind trace validation does not know: ${r.kind}`);
  }
  if (released.length && r.kind !== "pipeline_done") throw new Error(`record ${rec} (${r.text}) releases buffers, and is not a pipeline done`);
  return steps;
}

/** The runs of a trace's splits, by the key of the event each sent (its outcome). */
function runEnds(trace: Trace): Ends {
  const ends = new Map<string, Extract<ModelStep, { kind: "run" }>>();
  trace.records.forEach((r, rec) => {
    if (r.kind !== "process") return;
    const m = ranEvent(r, rec);
    const key = eventKey(m).join();
    if (ends.has(key)) throw new Error(`record ${rec} (${r.text}) runs split ${m.split}, attempt ${m.attempt}, on W${m.worker} a second time`);
    const outcome = m.type === "SplitDone" ? "done" : m.lost ? "lost" : "error";
    ends.set(key, { kind: "run", rec, worker: m.worker, pipeline: m.pipeline, split: id(m.split), attempt: m.attempt, outcome, parts: m.type === "SplitDone" ? m.partitions : [] });
  });
  return ends;
}

/** The model's steps of a trace, in order; a record's last step carries the partition
 * owners after it. A split a worker ran starts at its record (Start) and ends where
 * its event is taken or lost (Finish), so splits of a worker whose times overlap run
 * on its cores at once in the model too. A split whose event is never taken (the
 * query was over first) never ends there. */
export function modelSteps(trace: Trace): ModelStep[] {
  const out: ModelStep[] = [];
  const ends = runEnds(trace);
  trace.records.forEach((r, rec) => {
    const steps = stepsOf(r, rec, ends);
    const owners = r.owners.map((o): OwnerTriple => [o.partitioning, o.partition, o.worker]);
    steps.forEach((s, i) => out.push(i === steps.length - 1 ? { ...s, owners } : s));
  });
  return out;
}

// --- TLA+ text --------------------------------------------------------------------

/** A value written as TLA+: a number, a string, a boolean, a name (`NoBuffer`), a set,
 * a sequence, a record, or a function from numbers. */
export type Tla =
  | number | string | boolean
  | { readonly name: string }
  | { readonly set: readonly Tla[] }
  | { readonly seq: readonly Tla[] }
  | { readonly rec: Readonly<Record<string, Tla>> }
  | { readonly fn: readonly (readonly [number, Tla])[] };

const quote = (s: string): string => `"${s.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"")}"`;

/** `v` as TLA+ text. */
export function tla(v: Tla): string {
  if (typeof v === "number") {
    if (!Number.isInteger(v)) throw new Error(`TLA+ has integers only, not ${v}`);
    return String(v);
  }
  if (typeof v === "string") return quote(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if ("name" in v) return v.name;
  if ("set" in v) return `{${v.set.map(tla).join(", ")}}`;
  if ("seq" in v) return `<<${v.seq.map(tla).join(", ")}>>`;
  if ("rec" in v) {
    const fields = Object.entries(v.rec);
    if (!fields.length) throw new Error("a TLA+ record has at least one field");
    return `[${fields.map(([k, x]) => `${k} |-> ${tla(x)}`).join(", ")}]`;
  }
  if (!v.fn.length) return "<<>>";
  return v.fn.map(([k, x]) => `(${k} :> ${tla(x)})`).join(" @@ ");
}

const set = (xs: readonly Tla[]): Tla => ({ set: xs });
const seq = (xs: readonly Tla[]): Tla => ({ seq: xs });
const tuples = (xs: readonly (readonly number[])[]): Tla => set(xs.map((x) => seq(x)));
const NoBuffer: Tla = { name: "NoBuffer" };
const NoWorker: Tla = { name: "NoWorker" };
const NoLimit: Tla = { name: "NoLimit" };

/** A model step as a TLA+ record. */
function stepValue(s: ModelStep, diagnose: boolean): Tla {
  const extra: Record<string, Tla> = { diagnose, ...(s.owners ? { owners: tuples(s.owners) } : {}) };
  switch (s.kind) {
    case "stop":
      return { rec: { kind: s.kind, rec: s.rec, node: s.node, lost: set(s.lost.map((e) => seq(e))), copies: tuples(s.copies), ...extra } };
    case "ready":
      return {
        rec: {
          kind: s.kind, rec: s.rec, pipeline: s.pipeline, first: s.first,
          splits: seq(s.splits.map((x) => ({
            rec: {
              pipeline: x.pipeline, file: x.file, partition: x.partition, reads: tuples(x.reads),
              status: "pending", worker: NoWorker, attempt: 0,
            },
          }))),
          ...extra,
        },
      };
    case "dispatch":
      return { rec: { kind: s.kind, rec: s.rec, split: s.split, worker: s.worker, attempt: s.attempt, refs: tuples(s.refs), whole: tuples(s.whole), ...extra } };
    case "start":
      return { rec: { kind: s.kind, rec: s.rec, worker: s.worker, split: s.split, attempt: s.attempt, ...extra } };
    case "run":
      return { rec: { kind: s.kind, rec: s.rec, worker: s.worker, pipeline: s.pipeline, split: s.split, attempt: s.attempt, outcome: s.outcome, parts: set(s.parts), ...extra } };
    case "receive":
      return { rec: { kind: s.kind, rec: s.rec, type: s.type, worker: s.worker, split: s.split, attempt: s.attempt, enough: s.enough, ...extra } };
    case "check":
      return { rec: { kind: s.kind, rec: s.rec, what: s.what, pipeline: s.pipeline, released: set(s.released), releasedTo: set(s.releasedTo), ...extra } };
    default: {
      const never: never = s;
      throw new Error(`a step of an unknown kind: ${JSON.stringify(never)}`);
    }
  }
}

/** The plan of a trace as the model's constants (TWorkers, TPipes, TBufs, TPart), as
 * TLA+ definitions. The model has one worker per node, worker w on node w: a trace of
 * a run with another placement is refused. */
function planDefinitions(trace: Trace): string {
  const { plan } = trace;
  for (const w of plan.workers) {
    if (w.worker !== w.node) throw new Error(`worker ${w.worker} of the trace is on node ${w.node}: the model has one worker per node, worker w on node w`);
  }
  const files: string[] = [];
  const pipes = plan.pipelines.map((p): readonly [number, Tla] => {
    let source: Tla;
    let filtered = false;
    if (p.source.kind === "files") {
      const tokens = p.source.files.map((f) => fileTokenOf(p.pipeline, f));
      files.push(...tokens);
      filtered = p.source.filtered;
      source = { rec: { files: seq(tokens), buffer: NoBuffer, whole: false, always: set([]) } };
    } else {
      source = { rec: { files: seq([]), buffer: p.source.buffer, whole: p.source.whole, always: set(p.source.always) } };
    }
    return [p.pipeline, {
      rec: {
        dependsOn: set(p.dependsOn), source,
        wholeInputs: set(p.wholeInputs.map((w) => ({ rec: { buffer: w.buffer, per: w.per } }))),
        sink: p.sink ?? NoBuffer, filtered,
      },
    }];
  });
  const bufs = plan.buffers.map((b): readonly [number, Tla] => [b.buffer, {
    rec: { mode: b.mode, n: b.n, partitioning: b.partitioning, producer: b.producer, consumers: set(b.consumers), enough: b.enough ?? NoLimit },
  }]);
  return [
    `TWorkers == ${tla(set(plan.workers.map((w) => w.worker)))}`,
    `TPipes ==\n    ${tla({ fn: pipes }).replaceAll(" @@ ", "\n @@ ")}`,
    `TBufs ==\n    ${tla({ fn: bufs }).replaceAll(" @@ ", "\n @@ ")}`,
    // the model reads Part only in Outs, which trace validation replaces
    `TPart == [t \\in ${tla(set(files))} |-> 0]`,
  ].join("\n\n");
}

/** A trace to check: its name in the output, and its steps. With `diagnose`, its last
 * step is not taken: KostkaTrace prints what the model has when it comes to it. */
export interface TraceToCheck {
  readonly name: string;
  readonly steps: readonly ModelStep[];
  readonly diagnose?: boolean;
}

/** The plans of two traces are the same: the traces can be checked in one module. */
const samePlan = (a: Trace, b: Trace): boolean => JSON.stringify(a.plan) === JSON.stringify(b.plan);

/** `Trace_<name>.tla` and its .cfg: the plan of `plan` as the model's constants, and
 * the traces' steps as `TTraces`, trace n checked as tr = n. Every trace has that plan. */
export function traceModule(name: string, plan: Trace, traces: readonly TraceToCheck[], maxStops: number): { tla: string; cfg: string } {
  if (!/^\w+$/.test(name)) throw new Error(`a module name is a word, not ${name}`);
  const body = traces.map((t, i) => {
    const steps = t.steps.map((s, j) => `      ${tla(stepValue(s, t.diagnose === true && j === t.steps.length - 1))}`);
    return `    \\* ${i + 1}: ${t.name}\n    <<\n${steps.join(",\n")}\n    >>`;
  }).join(",\n");
  const module = `---- MODULE ${name} ----
\\* Written by tools/tla.mjs (npm run tla -- --traces): ${traces.length} trace${traces.length === 1 ? "" : "s"} of runs of the
\\* code, for tla/KostkaTrace.tla to check against the model. Do not edit.
EXTENDS KostkaTrace

${planDefinitions(plan)}

TTraces == <<
${body}
>>

====
`;
  const cfg = `\\* Written by tools/tla.mjs: checks the traces of ${name}.tla against the model.
CONSTANTS
    Workers <- TWorkers
    Pipes <- TPipes
    Bufs <- TBufs
    Part <- TPart
    Cores = ${plan.plan.cores}
    QueueDepth = ${plan.plan.queueDepth}
    MaxStops = ${maxStops}
    Errors = TRUE
    Traces <- TTraces
    Outs <- TraceOuts
    OwnerChoices <- TraceOwnerChoices
    PrefetchChoices <- TracePrefetchChoices
    HoldsEnough <- TraceHoldsEnough

INIT TraceInit
NEXT TraceNext

\\* The properties that do not depend on tokens: a trace's tokens say nothing of the
\\* data (TraceOuts).
INVARIANTS
    OneOwner
    QueuesBounded
    CoresBounded
    ReleasedNotNeeded
    WholeReadsWait

CHECK_DEADLOCK FALSE
`;
  return { tla: module, cfg };
}

/** The most traces in one module. TLC's parser needs memory for every value written
 * in a module; a module of 27 traces (900 KB) did not fit in the 200 MB TLC takes on
 * a machine with 1 GB of memory. Each module costs a start of TLC (10 s or so). */
export const TRACES_PER_MODULE = 6;

/** Groups runs by plan, for one module each (runs of a query share its plan), with at
 * most `perModule` runs in a group. */
export function byPlan(runs: readonly TraceRun[], perModule = TRACES_PER_MODULE): TraceRun[][] {
  const groups: TraceRun[][] = [];
  for (const r of runs) {
    const g = groups.find((x) => x.length < perModule && x[0]!.query === r.query && samePlan(x[0]!.trace, r.trace)); // a group has a run
    if (g) g.push(r);
    else groups.push([r]);
  }
  return groups;
}

// --- TLC's verdicts ---------------------------------------------------------------

/** What KostkaTrace printed for a trace: accepted, or rejected at a step (from 1). */
export type Verdict =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly step: number };

/** The verdict on each of `count` traces (1, 2...) from TLC's output: accepted when a
 * behaviour took every step; otherwise rejected at the step after the furthest one any
 * behaviour took (KostkaTrace prints <<"took", tr, l>> for each step taken). */
export function parseVerdicts(out: string, count: number): Map<number, Verdict> {
  const took = new Map<number, number>();
  for (const m of out.matchAll(/<<\s*"took",\s*(\d+),\s*(\d+)\s*>>/g)) {
    const tr = Number(m[1]), l = Number(m[2]);
    took.set(tr, Math.max(took.get(tr) ?? 0, l));
  }
  const accepted = new Set([...out.matchAll(/<<\s*"accepted",\s*(\d+)\s*>>/g)].map((m) => Number(m[1])));
  const verdicts = new Map<number, Verdict>();
  for (let tr = 1; tr <= count; tr++) verdicts.set(tr, accepted.has(tr) ? { accepted: true } : { accepted: false, step: (took.get(tr) ?? 0) + 1 });
  return verdicts;
}

/** What the model had at a step marked diagnose, from TLC's output: the value
 * KostkaTrace printed as <<"why", tr, l, value>> (TLC may wrap it onto lines that start
 * with spaces), or null when it printed none. */
export function parseWhy(out: string): string | null {
  const m = /<<\s*"why",\s*\d+,\s*\d+,\s*/.exec(out);
  if (!m) return null;
  const lines = out.slice(m.index + m[0].length).split("\n");
  const end = lines.findIndex((l, i) => i > 0 && !/^\s/.test(l));
  return lines.slice(0, end < 0 ? lines.length : end).join(" ").replace(/\s+/g, " ").trim().replace(/\s*>>$/, "");
}


/** What a rejected step was, for people: the model's step and the record it came from. */
export function describeStep(s: ModelStep): string {
  switch (s.kind) {
    case "stop": return `StopNode(${s.node})`;
    case "ready": return `Ready(P${s.pipeline}) with ${s.splits.length} splits from split ${s.first}`;
    case "dispatch": return `Dispatch or Move: split ${s.split} (the code's ${s.split - 1}), attempt ${s.attempt}, to W${s.worker}`;
    case "start": return `Start: a core of W${s.worker} starts split ${s.split} (the code's ${s.split - 1}), attempt ${s.attempt}`;
    case "run": return `Finish: W${s.worker} runs split ${s.split} (the code's ${s.split - 1}) of P${s.pipeline}, attempt ${s.attempt}, and it ends ${s.outcome}`;
    case "receive": return s.type === "WorkerGone" ? `Receive: WorkerGone of W${s.worker}` : `Receive: ${s.type} of split ${s.split} (the code's ${s.split - 1}), attempt ${s.attempt}, from W${s.worker}`;
    case "check": return `a check that ${s.what === "pipeline_done" ? `P${s.pipeline} is done` : s.what === "enough" ? `P${s.pipeline}'s pending splits never sent are skipped` : `the query is ${s.what}`}`;
    default: {
      const never: never = s;
      throw new Error(`a step of an unknown kind: ${JSON.stringify(never)}`);
    }
  }
}

// --- bad traces -------------------------------------------------------------------

/** A run edited into one the model must reject (tla/bad-traces/<name>.ts). */
export interface BadTrace {
  /** What the edit does, in a sentence. */
  readonly what: string;
  /** The run it edits: a query of TRACE_QUERIES, and its stop (any stop: a run that
   * runTraces does not make is made for it). */
  readonly query: string;
  readonly stop: TraceStop | null;
  /** The edited trace, and the index of the record the model must reject. Throws when
   * the run has nothing to edit (the run changed): the fixture needs updating. */
  edit(trace: Trace): { readonly trace: Trace; readonly at: number };
}
