// A bad trace: the shuffle join's run, with a node stopped, edited so that the
// coordinator sends a split while an output it reads is lost. The record that sends it
// after the output was made again is moved to right after the coordinator took the
// WorkerGone that lost the output. The model must reject that record: Dispatch takes
// only a split that is not blocked, and Move only one whose partition has not started.
import type { BadTrace } from "../../tools/tla-traces.ts";
import type { Trace, TraceRecord } from "../../src/engines/kostka/trace.ts";

/** The splits whose pieces a record's AddSplits says where to read (as a stream or
 * whole), with the split each is for. */
function reads(r: TraceRecord): { split: number; from: number[] }[] {
  return r.messages.flatMap((m) => m.message.type === "AddSplits"
    ? m.message.splits.map((a) => ({ split: a.split, from: [...a.pieces, ...a.inputs.flatMap((i) => i.pieces)].map((p) => p.split) }))
    : []);
}

export const badTrace: BadTrace = {
  what: "a split sent while an output it reads is lost",
  query: "shuffle_join",
  stop: { afterSteps: 36, node: 0 },
  edit(trace: Trace) {
    const records = trace.records;
    const gone = records.findIndex((r) => r.kind === "worker_gone");
    if (gone < 0) throw new Error("the run has no WorkerGone: pick a run with a stop");
    // splits that made an output again after the stop: a SplitDone of attempt 2 or more
    const again = new Map<number, number>();
    records.forEach((r, i) => {
      if (i <= gone || r.kind !== "split_done") return;
      for (const m of r.messages) if (m.dir === "event" && m.message.type === "SplitDone" && m.message.attempt >= 2 && !again.has(m.message.split)) again.set(m.message.split, i);
    });
    // splits made before the stop, that is, splits the model has when the output is lost
    const made = new Set(records.slice(0, gone).flatMap((r) => r.made.map((s) => s.split)));
    const send = records.findIndex((r, i) => i > gone && r.kind === "assign" &&
      reads(r).some((x) => made.has(x.split) && x.from.some((s) => (again.get(s) ?? Infinity) < i)));
    if (send < 0) throw new Error("no split of the run reads an output made again after the stop: pick another stop");
    const moved = records[send]!; // found above
    const edited = [...records.slice(0, gone + 1), { ...moved, text: `(moved here) ${moved.text}` }, ...records.slice(gone + 1, send), ...records.slice(send + 1)];
    return { trace: { ...trace, records: edited }, at: gone + 1 };
  },
};
