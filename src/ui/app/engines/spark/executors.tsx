// The Spark-style engine's Executors tab: the timeline (a row per node, a lane per
// task slot: each slot is a thread of the node), then a card per executor: the node
// it is on, its task slots, busy (with which task) or free; the time its tasks took
// (state.units); its memory share and the memory each running task may hold; the
// shuffle files and broadcasts it holds, its failed tasks, and what its memory
// manager holds in memory and on disk (shuffle files, broadcast tables, task memory,
// spilled runs) (state.executors). And, from the node it is on (state.nodes): its
// disk, its bytes, and a button that stops the node (a failure: every executor on it
// is gone). Then the driver's log.

import type { Json, Query } from "../../store.ts";
import { bytes, ms, n, pc } from "../../format.ts";
import { KV, TimeBar } from "../../widgets.tsx";
import { KindChip } from "../../events.tsx";
import { StopButton, Timeline } from "../../timeline.tsx";

const KINDS: Record<string, string> = { shuffle: "shuffle files", broadcast: "broadcast tables", task: "task memory", spill: "spilled runs" };

/** The stage a held item belongs to (its label starts with "S<stage>"), or -1. */
const stageOf = (label: string) => Number(/^S(\d+)/.exec(label)?.[1] ?? -1);

function Strip({ items, cap }: { items: Json[]; cap: number }) {
  return (
    <div class="mstrip"><div class="mitems">
      {items.map((it) => <i class={`${stageOf(it.label) >= 0 ? pc(stageOf(it.label)) : "pc-x"} k-${it.kind}`} style={`width:max(3px, ${(100 * it.bytes) / Math.max(cap, 1)}%)`} title={`${it.label}: ${it.count > 1 ? `${n(it.count)} × ` : ""}${KINDS[it.kind] ?? it.kind}, ${bytes(it.bytes)}`} />)}
    </div></div>
  );
}

export function ExecutorsView({ q, state }: { q: Query; state: Json }) {
  const elapsed = state.elapsed_ms ?? 0;
  // the time each executor's tasks took, by category
  const timeOf = (x: Json) => {
    const mine = state.units.filter((u: Json) => u.executor === x.executor);
    const tm: Record<string, number> = {};
    for (const u of mine) for (const [k, v] of Object.entries(u.time_ms as Record<string, number>)) tm[k] = (tm[k] ?? 0) + v;
    return { runs: mine.length, busy: mine.reduce((a: number, u: Json) => a + (u.end_ms - u.start_ms), 0), tm };
  };
  const busiest = Math.max(1e-6, ...state.executors.map((x: Json) => timeOf(x).busy));
  return (
    <div class="stack" data-tour="spark-executors">
      <section class="panel stack">
        <div class="row"><h4 class="grow">Timeline</h4><span class="note">simulated time: {ms(elapsed)} · {n(state.units_run)} tasks · step {n(state.at)} of {n(state.events - 1)}</span></div>
        <Timeline q={q} state={state} />
        <p class="note">A row per node and a lane per task slot of each executor on it. Each slot is a thread of the node, not a core: it runs one task at a time, and the node's slots run side by side. Each rectangle is a task, colored by stage (striped: it ran again; outlined in red: it failed). Hatched: waiting for one of the node's cores, its network or its disk, which its slots share. Times are simulated: CPU {state.cluster.cpu === "model" ? "from the cost model" : "as measured in this browser"}, IO from bytes and the IO profile.</p>
      </section>
      <div class="wgrid" data-tour="executors">
        {state.executors.map((w: Json) => {
          const nd: Json = state.nodes[w.node];
          const gone = w.status === "gone";
          const slots: number = w.slots.length;
          const mine = timeOf(w);
          const tm = { ...mine.tm, idle: Math.max(0, elapsed * slots - mine.busy) };
          const files: Json[] = w.shuffle_files ?? [];
          const byShuffle = new Map<number, { count: number; bytes: number }>();
          for (const f of files) {
            const s = byShuffle.get(f.shuffle) ?? { count: 0, bytes: 0 };
            s.count++;
            s.bytes += f.bytes;
            byShuffle.set(f.shuffle, s);
          }
          return (
            <div class={`wcard ${gone ? "gone" : ""}`} data-tour={`ecard-${w.executor}`}>
              <div class="row"><b class="grow">Executor {w.executor}</b>{gone ? <span class="chip bad">gone</span> : <StopButton q={q} state={state} w={w.node} />}</div>
              <span class="note">on node {w.node} · {n(mine.runs)} tasks · busy {ms(mine.busy)} · {n(w.failed_tasks)} failed</span>
              <div class="slots" data-tour={`slots-${w.executor}`}>
                {w.slots.map((_: Json, slot: number) => {
                  const t = (w.running ?? []).find((x: Json) => x.slot === slot);
                  return <span class={`slot ${t ? `busy ${pc(t.stage)}` : ""}`} title={t ? `slot ${slot}: task ${t.partition}.${t.attempt} of stage ${t.stage} (TID ${t.tid})${t.ran ? ", ran: its TaskFinished is on the way" : ", waiting for its turn on the node"}` : `slot ${slot}: free`}>{t ? `S${t.stage}·${t.partition}` : "free"}</span>;
                })}
              </div>
              <TimeBar tm={tm} scale={Math.max(elapsed * slots, busiest)} legend={false} />
              <div class="wl">memory per running task: {bytes(w.memory_share)} (its {bytes(w.memory.memory.share)} / {slots} slot{slots === 1 ? "" : "s"})</div>
              <div class="wl">memory {bytes(w.memory.memory.used)} of {bytes(w.memory.memory.share)} (the node's {bytes(nd.memory.capacity)} / {state.settings.executorsPerNode} executor{state.settings.executorsPerNode === 1 ? "" : "s"}) · peak {bytes(w.memory.memory.peak)}</div>
              <Strip items={w.memory.memory.items} cap={w.memory.memory.share} />
              <div class="wl">disk {bytes(w.memory.disk.used)} of the node's {bytes(nd.disk.capacity)} · peak {bytes(w.memory.disk.peak)}</div>
              <Strip items={w.memory.disk.items} cap={nd.disk.capacity} />
              {byShuffle.size > 0 && <div class="wl">shuffle files: {[...byShuffle].map(([s, x]) => `shuffle ${s}: ${n(x.count)} (${bytes(x.bytes)})`).join(" · ")}</div>}
              {(w.broadcasts ?? []).length > 0 && <div class="wl">broadcasts: {w.broadcasts.map((b: Json) => `${b.broadcast} (${bytes(b.bytes)}, used by ${n(b.hits + 1)} task${b.hits ? "s" : ""})`).join(" · ")}</div>}
              <KV pairs={[[`node ${w.node}: storage read`, bytes(nd.bytes.storage_read)], ["network in / out", `${bytes(nd.bytes.network_in)} / ${bytes(nd.bytes.network_out)}`]]} />
            </div>
          );
        })}
      </div>
      <div class="tlegend">
        {Object.entries(KINDS).map(([k, l]) => <span><i class={`sw pc-x k-${k}`} />{l}</span>)}
        <span class="note">Memory and disk strips: each item as wide as its bytes, colored by the stage holding it. Shuffle files are written to disk; a broadcast's table is held in memory on every executor that read it. The Stop button is a failure: the node is gone with every executor on it, their running tasks and their shuffle files; it is not replaced.</span>
      </div>
      <section class="panel stack">
        <h4>Events so far</h4>
        <ul class="clog">{state.log.map(([t, text, kind, seq]: [number, string, string, number]) => <li class={seq === state.at ? "on" : ""}><span class="faint mono">{ms(t).padStart(9)}</span> <KindChip engine={state.engine} kind={kind} /> {text}</li>)}</ul>
      </section>
    </div>
  );
}
