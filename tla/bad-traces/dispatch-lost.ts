// A bad trace: the count's run with node 0 stopped after 32 steps, edited so that the
// coordinator sends a split while an output it reads is lost. (A run of the count,
// not of the shuffle join: until the coordinator keeps its new per-worker limit, the
// model rejects the shuffle join's runs with a stop earlier, when they send splits
// again: see tla/KNOWN.md.) After the stop, an output is lost and made again by its
// split running again. Right before the record that takes that SplitDone, a new
// record is put in: an AddSplits of a pending split that reads the output, with each
// piece where the output was when it was lost (as a coordinator that does not check
// would send it). The split is pending, its worker owns its partition and has room
// (fewer than the queue depth queued on it, of every pipeline), and the pieces are
// where the coordinator last knew them: the only rule the step breaks is that
// Dispatch takes a split that is not blocked (Blocked: an output it reads is not
// available). With that rule taken out of the model, TLC takes the step.
import type { BadTrace } from "../../tools/tla-traces.ts";
import type { Trace, TraceAssigned, TracePiece, TraceRecord } from "../../src/engines/kostka/trace.ts";

type Status = "pending" | "queued" | "done";

/** What the records up to (not including) `end` say of each split's status, the
 * worker it is queued on, and where each output (split, partition) was last made. */
function replay(records: readonly TraceRecord[], end: number) {
  const status = new Map<number, Status>();
  const queuedOn = new Map<number, number>();
  const holder = new Map<string, number>();
  for (const r of records.slice(0, end)) {
    for (const s of r.made) status.set(s.split, "pending");
    for (const { dir, message: m } of r.messages) {
      if (dir === "command" && m.type === "AddSplits") {
        for (const a of m.splits) {
          status.set(a.split, "queued");
          queuedOn.set(a.split, m.worker);
        }
      } else if (dir === "event" && m.type === "SplitDone") {
        status.set(m.split, "done");
        for (const p of m.pieces) holder.set(`${p.split}:${p.partition}`, m.worker);
      } else if (dir === "event" && m.type === "SplitFailed") {
        status.set(m.split, "pending");
      } else if (dir === "event" && m.type === "WorkerGone") {
        for (const [s, w] of queuedOn) if (w === m.worker && status.get(s) === "queued") status.set(s, "pending");
      }
    }
  }
  /** How many splits are queued on worker w, of every pipeline. */
  const queued = (w: number) => [...queuedOn].filter(([s, x]) => x === w && status.get(s) === "queued").length;
  return { status, holder, queued };
}

/** The split as its pipeline made it. */
function made(records: readonly TraceRecord[], split: number) {
  for (const r of records) for (const s of r.made) if (s.split === split) return s;
  throw new Error(`split ${split} was never made`);
}

/** The split sent in a record's AddSplits, with the worker it went to. */
function sends(r: TraceRecord): { a: TraceAssigned; worker: number }[] {
  return r.messages.flatMap((m) => m.dir === "command" && m.message.type === "AddSplits"
    ? m.message.splits.map((a) => ({ a, worker: m.message.worker }))
    : []);
}

export const badTrace: BadTrace = {
  what: "a split sent while an output it reads is lost",
  query: "count",
  stop: { afterSteps: 32, node: 0 },
  edit(trace: Trace) {
    const records = trace.records;
    const gone = records.findIndex((r) => r.kind === "worker_gone");
    if (gone < 0) throw new Error("the run has no WorkerGone: pick a run with a stop");
    // each record after the stop that takes a SplitDone of attempt 2 or more: the
    // output it makes was lost until then
    for (let again = gone + 1; again < records.length; again++) {
      const done = records[again]!.messages.find((m) => m.dir === "event" && m.message.type === "SplitDone" && m.message.attempt >= 2);
      if (!done || done.message.type !== "SplitDone") continue;
      const remade = done.message.split;
      const { status, holder, queued } = replay(records, again);
      const owners = records[again - 1]!.owners;
      // a pending split whose next send reads an output of the split made again, to
      // a worker that owns its partition and has room in its queue then
      for (let send = again; send < records.length; send++) {
        for (const { a, worker } of sends(records[send]!)) {
          const all = [...a.pieces, ...a.inputs.flatMap((i) => i.pieces)];
          if (status.get(a.split) !== "pending" || !all.some((p) => p.split === remade)) continue;
          const s = made(records, a.split);
          if (s.kind !== "buffer") continue;
          const partitioning = trace.plan.buffers[s.buffer]!.partitioning;
          if (!owners.some((o) => o.partitioning === partitioning && o.partition === s.partition && o.worker === worker)) continue;
          if (queued(worker) >= trace.plan.queueDepth) continue;
          if (records.slice(again, send).some((r) => sends(r).some((x) => x.a.split === a.split))) continue;
          // each piece where its output was last made before the record `again`
          const before = (p: TracePiece): TracePiece => ({ ...p, worker: holder.get(`${p.split}:${p.partition}`) ?? p.worker });
          const sent: TraceAssigned = { ...a, pieces: a.pieces.map(before), inputs: a.inputs.map((i) => ({ ...i, pieces: i.pieces.map(before) })) };
          const from = records[send]!;
          // `sends(from)` found this split's assignment in an AddSplits of `from`, so
          // the find below always succeeds
          const message = from.messages.find((m) => m.dir === "command" && m.message.type === "AddSplits" && m.message.splits.some((x) => x.split === a.split))!;
          if (message.message.type !== "AddSplits") continue;
          const inserted: TraceRecord = {
            ...from,
            text: `(put in) AddSplits ${a.split} (attempt ${a.attempt}) of P${s.pipeline} to W${worker}, while output (split ${remade}) it reads is lost: its pieces where they were before`,
            kind: "assign", node: null, worker: null, pipeline: s.pipeline, stopped: null,
            messages: [{ dir: "command", message: { ...message.message, worker, splits: [sent] } }],
            made: [],
            // the owners do not change: they are those after the record before it
            owners,
          };
          return { trace: { ...trace, records: [...records.slice(0, again), inserted, ...records.slice(again)] }, at: again };
        }
      }
    }
    throw new Error("no pending split of the run reads an output made again after the stop: pick another stop");
  },
};
