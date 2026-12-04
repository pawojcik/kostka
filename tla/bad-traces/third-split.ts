// A bad trace: the shuffle join's run on 2 nodes of 2 cores, with no stop, edited so
// that a worker starts a third split while its 2 cores both run one. In the run, a
// worker W runs splits A and B at once (each started at its record, and running until
// the record that takes its event), and A's event is taken at record k; the next
// split W runs after that, C, was sent to W before record k. C's record is moved to
// just before record k: there W starts C while A and B still run. C is queued on W
// and the oldest split there that is not running, so the only rule the step breaks is
// that a core of W is free (Start: fewer than Cores of its splits run). With that
// rule taken out of the model, TLC takes the step, and the invariant CoresBounded
// fails at once; with both taken out, it accepts the trace.
import type { BadTrace } from "../../tools/tla-traces.ts";
import type { Trace, TraceMessage, TraceRecord } from "../../src/engines/kostka/trace.ts";

/** The event a record's split sent, if the record is a split a worker ran. */
function ran(r: TraceRecord): Extract<TraceMessage, { type: "SplitDone" | "SplitFailed" }> | null {
  if (r.kind !== "process") return null;
  const m = r.messages.find((x) => x.dir === "event")?.message;
  return m && (m.type === "SplitDone" || m.type === "SplitFailed") ? m : null;
}

/** The event a coordinator's record takes, if it is a split's. */
function takes(r: TraceRecord): Extract<TraceMessage, { type: "SplitDone" | "SplitFailed" }> | null {
  if (r.kind === "process") return null;
  const m = r.messages.find((x) => x.dir === "event")?.message;
  return m && (m.type === "SplitDone" || m.type === "SplitFailed") ? m : null;
}

/** The record that sends split `split` (attempt `attempt`) to a worker. */
function sentAt(records: readonly TraceRecord[], split: number, attempt: number): number {
  return records.findIndex((r) => r.messages.some((m) => m.dir === "command" && m.message.type === "AddSplits" && m.message.splits.some((a) => a.split === split && a.attempt === attempt)));
}

export const badTrace: BadTrace = {
  what: "a third split started on a worker whose 2 cores both run one",
  query: "shuffle_join_cores",
  stop: null,
  edit(trace: Trace) {
    const records = trace.records;
    if (trace.plan.cores !== 2) throw new Error(`the run is on nodes of ${trace.plan.cores} cores, not 2: pick a run on 2 cores`);
    // the splits running on each worker before each record: started, event not taken
    const running = new Map<number, Set<string>>();
    const key = (m: { split: number; attempt: number }) => `${m.split}:${m.attempt}`;
    for (let k = 0; k < records.length; k++) {
      const r = records[k]!;
      const done = takes(r);
      if (done) {
        const on = running.get(done.worker) ?? new Set<string>();
        if (on.size === 2 && on.has(key(done))) {
          // the next split this worker runs, after record k
          const next = records.findIndex((x, i) => i > k && ran(x)?.worker === done.worker);
          const c = next >= 0 ? ran(records[next]!) : null;
          if (c && c.attempt === 1 && sentAt(records, c.split, c.attempt) < k && sentAt(records, c.split, c.attempt) >= 0) {
            const moved: TraceRecord = { ...records[next]!, text: `(moved) ${records[next]!.text}`, owners: records[k - 1]!.owners };
            const edited = [...records.slice(0, k), moved, ...records.slice(k, next), ...records.slice(next + 1)];
            return { trace: { ...trace, records: edited }, at: k };
          }
        }
        on.delete(key(done));
      }
      const m = ran(r);
      if (m) running.set(m.worker, (running.get(m.worker) ?? new Set<string>()).add(key(m)));
    }
    throw new Error("no worker ran 2 splits at once and then a third that was sent before: pick another run");
  },
};
