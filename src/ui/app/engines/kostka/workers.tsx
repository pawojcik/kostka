// kostka's Workers tab: the timeline (a row per node, with a lane per core of its
// worker and one for its prefetches), then each worker (state.workers, one per node)
// with the node it is on, the split running on each of its cores at the time of the
// step, the time its splits took by category (state.units), its queued splits with
// what was prefetched for each (reading, in memory, on disk, dropped), the hash
// tables it caches and what its memory manager holds in memory (against its share:
// the node's memory) and on disk. A worker whose node is gone says so. The machines
// themselves (their bytes, disk, charts and the Stop button) are on the shared Nodes
// tab. Then the coordinator's log.

import type { Json, Query } from "../../store.ts";
import { bytes, ms, n, pc } from "../../format.ts";
import { TimeBar } from "../../widgets.tsx";
import { KindChip } from "../../events.tsx";
import { Timeline } from "../../timeline.tsx";
import { timeByRunner } from "../../runners.ts";

const KINDS: Record<string, string> = { output: "output pieces", hash: "hash table", groups: "aggregate groups", sort: "sort buffer", buffer: "buffers", prefetch: "prefetched input" };

/** What was prefetched for a queued split, in a few words: nothing yet, still being
 * read, or where its parts are (in memory, on disk, or dropped). */
function prefetchText(p: Json): string {
  if (!p) return "not prefetched yet";
  if (p.reading) return `prefetching, until ${ms(p.end_ms)}`;
  const parts = [p.memory > 0 ? `${bytes(p.memory)} in memory` : "", p.disk > 0 ? `${bytes(p.disk)} on disk` : "", p.dropped > 0 ? `${n(p.dropped)} part${p.dropped === 1 ? "" : "s"} dropped` : ""].filter(Boolean);
  return `prefetched: ${parts.length ? parts.join(", ") : "nothing"}`;
}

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
  const timeOf = (w: Json) => timeByRunner<Json>(state.units, (u) => !u.prefetch && u.worker === w.worker);
  const busiest = Math.max(1e-6, ...state.workers.map((w: Json) => timeOf(w).busy));
  return (
    <div class="stack">
      <section class="panel stack">
        <div class="row"><h4 class="grow">Timeline</h4><span class="note">simulated time: {ms(elapsed)} · {n(state.units_run)} units · step {n(state.at)} of {n(state.events - 1)}</span></div>
        <Timeline q={q} state={state} />
        <p class="note">A row per node, with a lane per core of its worker (Wn is on node n) and a lane for its prefetches; a rectangle per split it ran, colored by pipeline (striped: it ran again after a failure; outlined in red: it failed), and a lighter, dashed one per prefetch: a queued split's input read ahead while other splits ran. The line is the worker's clock: when it is free again. Times are simulated: CPU {state.cluster.cpu === "model" ? "from the cost model" : "as measured in this browser"}, IO from bytes and the IO profile.</p>
      </section>
      <div class="wgrid" data-tour="workers">
        {state.workers.map((w: Json) => {
          const mine = timeOf(w);
          const tm = { ...mine.tm, idle: Math.max(0, elapsed - mine.busy) };
          const gone = w.status === "gone";
          return (
            <div data-tour={`wcard-${w.worker}`} class={`wcard ${gone ? "gone" : ""}`}>
              <div class="row"><b class="grow">W{w.worker}</b>{gone ? <span class="chip bad">node {w.node} is gone</span> : <span class="chip">on node {w.node}</span>}</div>
              <span class="note">{gone ? `gone with node ${w.node}` : `on node ${w.node}`} · {n(w.cores)} core{w.cores === 1 ? "" : "s"} · {n(mine.runs)} split{mine.runs === 1 ? "" : "s"} · busy {ms(mine.busy)}</span>
              {!gone && <div class="wcores" data-tour={`wcores-${w.worker}`}>
                {Array.from({ length: w.cores }, (_, c) => {
                  const r = w.running.find((x: Json) => x.core === c);
                  return r
                    ? <span class={`wcore ${pc(r.pipeline)}`} title={`core ${c} runs split ${r.split} of P${r.pipeline}${r.attempt > 1 ? ` (attempt ${r.attempt})` : ""}, from ${ms(r.start_ms)} to ${ms(r.end_ms)}`}>core {c}: P{r.pipeline} split {r.split}</span>
                    : <span class="wcore idle" title={`core ${c} runs no split at the time of this step`}>core {c}: idle</span>;
                })}
              </div>}
              {w.queued.length > 0 && <div class="wl" data-tour={`wqueued-${w.worker}`}>queued: {w.queued.flatMap((x: Json) => x.splits.map((s: Json) => ({ ...s, pipeline: x.pipeline }))).map((s: Json, i: number) => <>{i > 0 ? " · " : ""}<span title={prefetchText(s.prefetch)}>P{s.pipeline} split {s.id}{s.attempt > 1 ? ` (attempt ${s.attempt})` : ""} <span class="faint">({prefetchText(s.prefetch)})</span></span></>)}</div>}
              {w.cache.length > 0 && <div class="wl">cached hash tables: {w.cache.map((c: Json) => `B${c.buffer}${/:p(\d+)/.exec(c.key) ? ` #${/:p(\d+)/.exec(c.key)![1]}` : ""}`).join(", ")}</div>}
              <TimeBar tm={tm} scale={Math.max(elapsed, busiest)} legend={false} />
              <div class="wl">memory {bytes(w.memory.memory.used)} of {bytes(w.memory.memory.share)} (the node's) · peak {bytes(w.memory.memory.peak)}</div>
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
        <span class="note">Memory strips: each item as wide as its bytes, colored by the pipeline holding it. While its splits run, the worker reads ahead the input of its queued splits (a data file's bytes, and the pieces on other nodes): into memory if there is room, else to the node's disk, else not at all. When something new doesn't fit in the node's memory, its memory manager moves prefetched input to disk first (or drops it, if the disk is full), then spills pieces, oldest first; the splits running on its cores share it, and a hash table two of them need is built once. The disk strip is as wide as the worker's peak on disk. Stopping a node (on the Nodes tab) is a failure: its worker is gone with its running and queued splits, its pieces and its hash tables; it is not replaced.</span>
      </div>
      <section class="panel stack">
        <h4>Events so far</h4>
        <ul class="clog">{state.log.map(([t, text, kind, seq]: [number, string, string, number]) => <li class={seq === state.at ? "on" : ""}><span class="faint mono">{ms(t).padStart(9)}</span> <KindChip engine={state.engine} kind={kind} /> {text}</li>)}</ul>
      </section>
    </div>
  );
}
