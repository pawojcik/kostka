// The timeline: a row per node and, inside it, a lane per thread, on the simulated
// clock. A thread is the engine's lane on its node (a kostka worker, a Spark task
// slot, or a kostka worker's prefetch lane), named by the engine's views
// (engines/views.ts). Each unit of work is a rectangle in its thread's lane, drawn as
// its engine says; the time it spent waiting for one of the node's cores, its
// network, its disk, a hash table another unit is building or its input being
// prefetched is hatched, a pattern for each, with a legend (the last two only when a
// unit waited for one). The line is the thread's clock: when it is free again.
// (The Stop button, which stops a node, is on the Nodes tab: nodes.tsx.)

import type { Json, Query } from "./store.ts";
import { ms } from "./format.ts";
import { viewsOf } from "./engines/index.ts";

/** What a unit can wait for, as its segments name it, and how the legend says it. */
const WAITS = [["wait:cpu", "waiting for a core"], ["wait:network", "waiting for the network"], ["wait:disk", "waiting for the disk"], ["wait:table", "waiting for a hash table another split is building"], ["wait:prefetch", "waiting for its input, still being prefetched"]] as const;
/** Waits the legend always shows; the others only when a unit waited for one. */
const ALWAYS = new Set(["wait:cpu", "wait:network", "wait:disk"]);
/** The CSS class of a wait segment's hatching ("wait:cpu" -> "wait-cpu"). */
const waitClass = (kind: string) => kind.replace(":", "-");

export function Timeline({ q, state, compact = false }: { q: Query; state: Json; compact?: boolean }) {
  const v = viewsOf(state.engine);
  const end = Math.max(state.elapsed_ms ?? 0, 1e-6);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * end);
  const pct = (x: number) => (100 * x) / end;
  const lanes: { nd: Json; t: number; clock: number; name: string }[] = state.nodes.flatMap((nd: Json) =>
    nd.threads.map((th: Json, t: number) => ({ nd, t, clock: th.clock_ms ?? 0, name: v.threadName(state, nd.node, t) })));
  // the labels' column fits the longest name, and the ✕ of a node gone
  const width = Math.max(3, ...lanes.map((l) => l.name.length)) + 2;
  return (
    <div data-tour="timeline" class={`tline ${compact ? "compact" : ""}`} style={`--tll:${width}ch`}>
      {lanes.map(({ nd, t, clock, name }) => {
        const gone = nd.status === "gone";
        return (
          <div class={`tlane ${gone ? "gone" : ""}`}>
            {!compact && <span class="tll mono">{name}{gone ? " ✕" : ""}</span>}
            <div class="tlt">
              {state.units.filter((u: Json) => u.node === nd.node && u.thread === t).map((u: Json) => {
                const look = v.unit(u, q);
                const span = Math.max(u.end_ms - u.start_ms, 1e-9);
                return (
                  <i class={`${look.cls} ${look.on ? "hl" : ""}`} style={`left:${pct(u.start_ms)}%;width:max(2px, ${pct(u.end_ms - u.start_ms)}%)`} title={look.title} onClick={look.select}>
                    {u.segments.filter((s: Json) => String(s[0]).startsWith("wait:")).map((s: Json) => (
                      <b class={`wait ${waitClass(s[0])}`} style={`left:${(100 * (s[1] - u.start_ms)) / span}%;width:${(100 * (s[2] - s[1])) / span}%`} />
                    ))}
                    {compact ? "" : look.text}
                  </i>
                );
              })}
              <span class="tnow" style={`left:${pct(clock)}%`} />
            </div>
          </div>
        );
      })}
      {!compact && (
        <div class="tlane axis"><span /><div class="tlt ticks">{ticks.map((t) => <span style={`left:${pct(t)}%`}>{ms(t)}</span>)}</div></div>
      )}
      {!compact && (
        <div class="legend tlegend">{WAITS.filter(([kind]) => ALWAYS.has(kind) || state.units.some((u: Json) => u.segments.some((s: Json) => s[0] === kind))).map(([kind, label]) => <span><i class="wswatch"><b class={`wait ${waitClass(kind)}`} /></i>{label}</span>)}</div>
      )}
    </div>
  );
}
