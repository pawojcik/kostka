// The Nodes tab, shared by every engine: the machines of the cluster, apart from the
// engine's runners on them. A card per node (state.nodes) with its status, its cores,
// memory and disk, what the engine runs on it (its threads, named by the engine's
// views), the bytes it moved, a Stop button (a failure), and four charts over
// simulated time: CPU, network in and out, disk read and write, memory and disk used.
// The charts come from the node's series in the state (charts.ts says where each
// value goes); every node's charts share one time axis, to the latest step's time, and
// a line marks the time of the step shown, so stepping through a query shows the
// charts fill in.

import { call } from "../rpc.ts";
import { S, toast, update, type Json, type Query } from "./store.ts";
import { bytes, ms, n } from "./format.ts";
import { KV } from "./widgets.tsx";
import { viewsOf } from "./engines/index.ts";
import { nodeCharts, svgPoints, timeX, type ChartLine } from "./charts.ts";

/** A chart's size in the SVG's own units; it is stretched to the card's width. */
const W = 300, H = 64;

/** Stops node `node` now: its engine's scheduler hears of it at once. Only at the
 * latest step, while the query runs. */
async function stop(q: Query, node: number): Promise<void> {
  if (S.busy) return;
  S.busy = true;
  q.pending = `Stopping node ${node}`;
  update();
  try {
    const r = await call("stopNode", q.key, node, q.events.length);
    q.events.push(...r.events);
    q.hist.set(r.at, r.state);
    q.state = r.state;
    q.at = null;
  } catch (e) {
    toast((e as Error).message);
  } finally {
    S.busy = false;
    q.pending = null;
    update();
  }
}

function StopButton({ q, state, node }: { q: Query; state: Json; node: number }) {
  if (state.nodes?.[node]?.status !== "up") return null;
  const latest = q.at === null;
  const over = state.done || !!state.error;
  const why = over ? "the query is over" : !latest ? "go to the latest step first: a failure happens now, not in the past" : `stop node ${node} now, with everything on it: the scheduler hears that its ${viewsOf(state.engine).nodeNoun}s are gone and recovers`;
  return (
    <button class="btn small danger" data-tour={`stop-${node}`} disabled={over || !latest || S.busy} title={why} onClick={() => void stop(q, node)}>Stop</button>
  );
}

/** How each series is named in a chart's legend and tooltip, and its line's class. */
const SERIES: Record<ChartLine["series"], { label: string; cls: string; value: (v: number) => string }> = {
  cpu: { label: "CPU busy", cls: "ln-a", value: (v) => `${Math.round(100 * v)}%` },
  network_in: { label: "in", cls: "ln-a", value: (v) => `${bytes(v)}/s` },
  network_out: { label: "out", cls: "ln-b", value: (v) => `${bytes(v)}/s` },
  disk_read: { label: "read", cls: "ln-a", value: (v) => `${bytes(v)}/s` },
  disk_write: { label: "write", cls: "ln-b", value: (v) => `${bytes(v)}/s` },
  memory: { label: "memory", cls: "ln-a", value: bytes },
  disk: { label: "disk", cls: "ln-b", value: bytes },
};

function Chart({ title, lines, top, shown_ms, end_ms, tour }: { title: string; lines: readonly ChartLine[]; top: string; shown_ms: number; end_ms: number; tour?: string }) {
  const x = timeX(shown_ms, { end_ms, top: 1, width: W, height: H });
  return (
    <div class="nchart" data-tour={tour}>
      <div class="row nchead"><span class="grow">{title}</span>{lines.map((l) => <span class={`nkey ${SERIES[l.series].cls}`}><i />{SERIES[l.series].label}</span>)}<span class="faint">top {top}</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={title}>
        <line class="nbase" x1="0" y1={H} x2={W} y2={H} vector-effect="non-scaling-stroke" />
        {lines.map((l) => <polyline class={SERIES[l.series].cls} points={svgPoints(l.points)} vector-effect="non-scaling-stroke" />)}
        <line class="nnow" x1={x} y1="0" x2={x} y2={H} vector-effect="non-scaling-stroke"><title>step shown: {ms(shown_ms)}</title></line>
      </svg>
    </div>
  );
}

export function NodesView({ q, state }: { q: Query; state: Json }) {
  const v = viewsOf(state.engine);
  const shown_ms: number = state.elapsed_ms ?? 0;
  // one time axis for every node and every step: to the latest step's time
  const latest: Json = q.state ?? state;
  const end_ms = Math.max(shown_ms, latest.elapsed_ms ?? 0);
  const charts = nodeCharts(state.nodes, end_ms, W, H, latest.nodes ?? []);
  const rate = (b: number) => `${bytes(b)}/s`;
  return (
    <div class="stack">
      <p class="note">A node is a machine of the cluster: its cores, its network interface (in and out), its local disk and its memory, the same for every engine. The {v.nodeNoun}s run on its threads, and take turns on its resources. Every chart runs from 0 to {ms(end_ms)}, the same axis for every node; the line is the step shown ({ms(shown_ms)}), so stepping through the query fills them in. Network and disk IO are scaled to the busiest node; CPU, memory and disk to the node's capacity.</p>
      <div class="ngrid" data-tour="nodes">
        {state.nodes.map((nd: Json, i: number) => {
          const c = charts[i];
          const gone = nd.status === "gone";
          const threads: string[] = nd.threads.map((_: Json, t: number) => v.threadName(state, nd.node, t));
          return (
            <div class={`wcard ncard ${gone ? "gone" : ""}`} data-tour={`ncard-${nd.node}`}>
              <div class="row"><b class="grow">Node {nd.node}</b>{gone ? <span class="chip bad">gone</span> : <span class="chip ok">up</span>}<StopButton q={q} state={state} node={nd.node} /></div>
              <span class="note">{n(nd.cores)} core{nd.cores === 1 ? "" : "s"} · memory {bytes(nd.memory.used)} of {bytes(nd.memory.capacity)} (peak {bytes(nd.memory.peak)}) · disk {bytes(nd.disk.used)} of {bytes(nd.disk.capacity)} (peak {bytes(nd.disk.peak)})</span>
              <span class="note" title={threads.join(", ")}>runs {threads.length ? threads.join(", ") : "nothing"} · {n(nd.runs)} {v.unitNoun}{nd.runs === 1 ? "" : "s"} · busy {ms(nd.busy_ms)}</span>
              {c && <>
                <Chart title="CPU" lines={c.cpu} top="100%" shown_ms={shown_ms} end_ms={end_ms} tour={`ncpu-${nd.node}`} />
                <Chart title="Network" lines={c.network} top={rate(c.network[0]?.top ?? 0)} shown_ms={shown_ms} end_ms={end_ms} tour={`nnet-${nd.node}`} />
                <Chart title="Disk IO" lines={c.diskIo} top={rate(c.diskIo[0]?.top ?? 0)} shown_ms={shown_ms} end_ms={end_ms} />
                <Chart title="Memory and disk used" lines={c.space} top="capacity" shown_ms={shown_ms} end_ms={end_ms} />
              </>}
              <KV pairs={[["storage read", bytes(nd.bytes.storage_read)], ["network in / out", `${bytes(nd.bytes.network_in)} / ${bytes(nd.bytes.network_out)}`], ["disk read / written", `${bytes(nd.bytes.disk_read)} / ${bytes(nd.bytes.disk_written)}`]]} />
            </div>
          );
        })}
      </div>
      <p class="note">Stop is a failure: the node is gone now, with every {v.nodeNoun} on it and everything in its memory and on its disk. It is not replaced; the {v.schedulerNoun} hears of it and recovers. Only at the latest step, while the query runs.</p>
    </div>
  );
}
