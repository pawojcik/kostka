// A bad trace: the count's run with node 0 stopped after 6 steps, edited so that the
// coordinator takes a SplitDone of an old attempt. (A run of the count, not of the
// shuffle join: until the coordinator keeps its new per-worker limit, the model
// rejects the shuffle join's runs with a stop earlier: see tla/KNOWN.md.) A split
// that was done runs again after the stop (its output was lost); right after the
// coordinator sends it again (attempt 2), a copy of the record where it took the
// split's first SplitDone (attempt 1) is put in, as if that event came again and was
// taken. The model must reject that record: the coordinator takes only an event of
// the split's current attempt, and that event is not on its way any more.
import type { BadTrace } from "../../tools/tla-traces.ts";
import type { Trace } from "../../src/engines/kostka/trace.ts";

export const badTrace: BadTrace = {
  what: "a SplitDone of an old attempt taken",
  query: "count",
  stop: { afterSteps: 6, node: 0 },
  edit(trace: Trace) {
    const records = trace.records;
    // the record that takes each split's SplitDone of attempt 1
    const first = new Map<number, number>();
    records.forEach((r, i) => {
      for (const m of r.messages) if (r.kind === "split_done" && m.dir === "event" && m.message.type === "SplitDone" && m.message.attempt === 1) first.set(m.message.split, i);
    });
    // the first record that sends one of those splits again (attempt 2)
    let again = -1, done = -1;
    records.forEach((r, i) => {
      if (again >= 0) return;
      for (const m of r.messages) {
        if (m.message.type !== "AddSplits") continue;
        const s = m.message.splits.find((a) => a.attempt === 2 && (first.get(a.split) ?? Infinity) < i);
        if (s) {
          again = i;
          done = first.get(s.split)!; // found above
        }
      }
    });
    if (again < 0) throw new Error("no split of the run was done and then sent again: pick another stop");
    const old = records[done]!; // an index of records
    const edited = [...records.slice(0, again + 1), { ...old, text: `(a copy, an old attempt) ${old.text}` }, ...records.slice(again + 1)];
    return { trace: { ...trace, records: edited }, at: again + 1 };
  },
};
