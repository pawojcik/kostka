// kostka's Workers tab: the timeline (a lane per worker, on its node), then each
// worker (state.workers) with the node it is on, the time its splits took by
// category (state.units), its queues, the hash tables it caches and what its memory
// manager holds in memory (against its share) and on disk. A worker whose node is gone
// says so. The machines themselves (their bytes, disk, charts and the Stop button)
// are on the shared Nodes tab. Then the coordinator's log.

import type { Json, Query } from "../../store.ts";
import { bytes, ms, n, pc } from "../../format.ts";
import { TimeBar } from "../../widgets.tsx";
import { KindChip } from "../../events.tsx";
import { Timeline } from "../../timeline.tsx";

const KINDS: Record<string, string> = { output: "output pieces", hash: "hash table", groups: "aggregate groups", sort: "sort buffer", buffer: "buffers" };

/** The pipeline a held item belongs to (its label starts with "P<pipeline>"), or -1. */
const pipelineOf = (label: string) => Number(/^P(\d+)/.exec(label)?.[1] ?? -1);

function Strip({ items, cap }: { items: Json[]; cap: number }) {
  return (
    <div class="mstrip">
      <div class="mitems">
        {items.map((it) => <i class={`${pipelineOf(it.label) >= 0 ? pc(pipelineOf(it.label)) : "pc-x"} k-${it.kind}`} style={`width:max(3px, ${(100 * it.bytes) / Math.max(cap, 1)}%)`} title={`${it.label}: ${it.count > 1 ? `${n(it.count)} × ` : ""}${KINDS[it.kind] ?? it.kind}, ${bytes(it.bytes)}`} />)}
      </div>
    </div>
  );
}

export function WorkersView({ q, state }: { q: Query; state: Json }) {
  const elapsed = state.elapsed_ms ?? 0;
  // the time each worker's splits took, by category
  const timeOf = (w: Json) => {
    const mine = state.units.filter((u: Json) => u.worker === w.worker);
    const tm: Record<string, number> = {};
    for (const u of mine) for (const [k, v] of Object.entries(u.time_ms as Record<string, number>)) tm[k] = (tm[k] ?? 0) + v;
    return { runs: mine.length, busy: mine.reduce((a: number, u: Json) => a + (u.end_ms - u.start_ms), 0), tm };
  };
  const busiest = Math.max(1e-6, ...state.workers.map((w: Json) => timeOf(w).busy));
  return (
    <div class="stack">
      <section class="panel stack">
        <div class="row"><h4 class="grow">Timeline</h4><span class="note">simulated time: {ms(elapsed)} · {n(state.units_run)} units · step {n(state.at)} of {n(state.events - 1)}</span></div>
        <Timeline q={q} state={state} />
        <p class="note">A row per node, with a lane per worker on it; a rectangle per split it ran, colored by pipeline (striped: it ran again after a failure; outlined in red: it failed). The line is the worker's clock: when it is free again. Times are simulated: CPU {state.cluster.cpu === "model" ? "from the cost model" : "as measured in this browser"}, IO from bytes and the IO profile.</p>
      </section>
      <div class="wgrid" data-tour="workers">
        {state.workers.map((w: Json) => {
          const mine = timeOf(w);
          const tm = { ...mine.tm, idle: Math.max(0, elapsed - mine.busy) };
          const gone = w.status === "gone";
          return (
            <div data-tour={`wcard-${w.worker}`} class={`wcard ${gone ? "gone" : ""}`}>
              <div class="row"><b class="grow">W{w.worker}</b>{gone ? <span class="chip bad">node {w.node} is gone</span> : <span class="chip">on node {w.node}</span>}</div>
              <span class="note">{gone ? `gone with node ${w.node}` : `on node ${w.node}`} · {n(mine.runs)} splits · busy {ms(mine.busy)}</span>
              {w.queued.length > 0 && <div class="wl">queued: {w.queued.map((x: Json) => `P${x.pipeline} ${x.splits.map((s: Json) => `${s.id}${s.attempt > 1 ? ` (attempt ${s.attempt})` : ""}`).join(", ")}`).join(" · ")}</div>}
              {w.cache.length > 0 && <div class="wl">cached hash tables: {w.cache.map((c: Json) => `B${c.buffer}${/:p(\d+)/.exec(c.key) ? ` #${/:p(\d+)/.exec(c.key)![1]}` : ""}`).join(", ")}</div>}
              <TimeBar tm={tm} scale={Math.max(elapsed, busiest)} legend={false} />
              <div class="wl">memory {bytes(w.memory.memory.used)} of {bytes(w.memory.memory.share)} · peak {bytes(w.memory.memory.peak)}</div>
              <Strip items={w.memory.memory.items} cap={w.memory.memory.share} />
              {(w.memory.disk.peak > 0 || w.memory.spills > 0) && <>
                <div class="wl">on disk {bytes(w.memory.disk.used)} · peak {bytes(w.memory.disk.peak)} · {n(w.memory.spills)} spills</div>
                <Strip items={w.memory.disk.items} cap={w.memory.disk.peak} />
              </>}
            </div>
          );
        })}
      </div>
      <div class="tlegend">
        {Object.entries(KINDS).map(([k, l]) => <span><i class={`sw pc-x k-${k}`} />{l}</span>)}
        <span class="note">Memory strips: each item as wide as its bytes, colored by the pipeline holding it. The worker's memory manager spills pieces to the node's disk, oldest first, when something new doesn't fit in its share of the node's memory. The disk strip is as wide as the worker's peak on disk. Stopping a node (on the Nodes tab) is a failure: every worker on it is gone with its queues, its pieces and its hash tables; they are not replaced.</span>
      </div>
      <section class="panel stack">
        <h4>Events so far</h4>
        <ul class="clog">{state.log.map(([t, text, kind, seq]: [number, string, string, number]) => <li class={seq === state.at ? "on" : ""}><span class="faint mono">{ms(t).padStart(9)}</span> <KindChip engine={state.engine} kind={kind} /> {text}</li>)}</ul>
      </section>
    </div>
  );
}
