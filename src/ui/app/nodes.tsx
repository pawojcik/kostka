// The Nodes tab, shared by every engine: the machines of the cluster, apart from the
// engine's runners on them. A full-width card per node (state.nodes) with its status,
// its cores, memory and disk, what the engine runs on it (its threads, named by the
// engine's views), the bytes it moved, a Stop button (a failure), and four charts over
// simulated time: CPU, network in and out, disk read and write, memory and disk used.
//
// charts.ts makes each chart's data from the node's series in the state: its times,
// its values in the chart's unit and its value axes, shared by every node. uPlot draws
// it here, in one component (Chart): a time axis in ms, a value axis in the unit, the
// series as stepped lines, and a dashed line at the step shown. Every node's charts
// share one time axis, to the latest step's time, so stepping through a query shows
// the charts fill in. The charts of a query share one cursor (uPlot's cursor sync, by
// time): pointing at a time on one chart shows, in every chart's legend on every node,
// each series' value at that time.

import uPlot from "uplot";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { call } from "../rpc.ts";
import { S, toast, update, type Json, type Query } from "./store.ts";
import { bytes, ms, n } from "./format.ts";
import { KV } from "./widgets.tsx";
import { viewsOf } from "./engines/index.ts";
import { MB, nodeCharts, pointAt, type ChartData, type SeriesName } from "./charts.ts";

/** A chart's height, CSS pixels: the plot and its axes, without the legend. */
const CHART_HEIGHT_PX = 180;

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

const perSecond = (v: number) => `${bytes(Math.round(v * MB))}/s`;

/** How each series is named in a chart's legend, its color (a CSS variable), and how
 * its value is written there, from the value in the chart's unit. */
const SERIES: Record<SeriesName, { label: string; color: string; value: (v: number) => string }> = {
  cpu: { label: "CPU busy", color: "--c-cpu", value: (v) => `${v.toFixed(0)}%` },
  network_in: { label: "in", color: "--c-cpu", value: perSecond },
  network_out: { label: "out", color: "--c-storage", value: perSecond },
  disk_read: { label: "read", color: "--c-cpu", value: perSecond },
  disk_write: { label: "write", color: "--c-storage", value: perSecond },
  memory: { label: "memory", color: "--c-cpu", value: (v) => bytes(Math.round(v * MB)) },
  disk: { label: "disk", color: "--c-storage", value: (v) => bytes(Math.round(v * MB)) },
};

/** uPlot's options for a chart: its axes and scales from `chart`, its colors from the
 * page's CSS variables (read from `el`, so they follow the theme), and the cursor
 * synced under `sync`. */
function chartOptions(chart: ChartData, el: HTMLElement, sync: string, width: number): uPlot.Options {
  const css = getComputedStyle(el);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const font = `11px ${css.fontFamily}`;
  const grid = { stroke: color("--line"), width: 1 };
  // tick values written as everywhere else in the workbench (2.5, not the browser's 2,5)
  const values = (_u: uPlot, ticks: number[]) => ticks.map((t) => t.toLocaleString("en-US"));
  const axis = { stroke: color("--muted"), grid, ticks: grid, font, labelFont: font, labelSize: 14, values };
  // the dashed line at the step shown, drawn over the series
  const shownLine = (u: uPlot) => {
    const x = u.valToPos(chart.shown_ms, "x", true);
    const ctx = u.ctx;
    ctx.save();
    ctx.strokeStyle = color("--ink");
    ctx.lineWidth = devicePixelRatio;
    ctx.setLineDash([3 * devicePixelRatio, 2 * devicePixelRatio]);
    ctx.beginPath();
    ctx.moveTo(x, u.bbox.top);
    ctx.lineTo(x, u.bbox.top + u.bbox.height);
    ctx.stroke();
    ctx.restore();
  };
  // each value holds from its point to the next: a span's value over the whole span
  const stepped = uPlot.paths.stepped?.({ align: 1 });
  return {
    width,
    height: CHART_HEIGHT_PX,
    scales: {
      x: { time: false, range: [0, chart.end_ms > 0 ? chart.end_ms : 1] },
      ...Object.fromEntries(chart.scales.map((s) => [s.key, { range: [0, s.top > 0 ? s.top : 1] }])),
    },
    axes: [
      { ...axis, scale: "x", label: "time (ms)", size: 30 },
      ...chart.scales.map((s) => ({ ...axis, scale: s.key, label: s.unit, side: s.side === "left" ? 3 as const : 1 as const, size: 50, grid: { ...grid, show: s.side === "left" } })),
    ],
    series: [
      // the time under the pointer, not the time of its span's point
      { label: "time", value: (u: uPlot) => (u.cursor.left === undefined || u.cursor.left < 0 ? "—" : ms(u.posToVal(u.cursor.left, "x"))) },
      ...chart.lines.map((l) => ({
        label: SERIES[l.series].label,
        scale: l.scale,
        stroke: color(SERIES[l.series].color),
        width: 1.5,
        paths: stepped,
        points: { show: false },
        value: (_u: uPlot, v: number | null) => (v === null || v === undefined ? "—" : SERIES[l.series].value(v)),
      })),
    ],
    cursor: {
      sync: { key: sync },
      // a line at the time only: a value's height means nothing on another chart
      y: false,
      // the span under the pointer, not the nearest point
      dataIdx: (_u, _s, _closest, x) => pointAt(chart, x),
      points: { show: false },
      drag: { x: false, y: false },
    },
    legend: { live: true },
    hooks: { draw: [shownLine] },
  };
}

/** One chart, drawn by uPlot from `chart`: made again when `chart` changes, and
 * resized with its box. */
function Chart({ title, chart, sync, tour }: { title: string; chart: ChartData; sync: string; tour?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const data: uPlot.AlignedData = [chart.times_ms.slice(), ...chart.lines.map((l) => l.values.slice())];
    const u = new uPlot(chartOptions(chart, el, sync, el.clientWidth), data, el);
    const resized = new ResizeObserver(() => { if (el.clientWidth !== u.width) u.setSize({ width: el.clientWidth, height: CHART_HEIGHT_PX }); });
    resized.observe(el);
    return () => { resized.disconnect(); u.destroy(); };
  }, [chart, sync]);
  return (
    <div class="nchart" data-tour={tour} title={`the dashed line is the step shown: ${ms(chart.shown_ms)}`}>
      <span class="nchead">{title}</span>
      <div ref={box} />
    </div>
  );
}

export function NodesView({ q, state }: { q: Query; state: Json }) {
  const v = viewsOf(state.engine);
  const shown_ms: number = state.elapsed_ms ?? 0;
  // one time axis for every node and every step: to the latest step's time
  const latest: Json = q.state ?? state;
  const end_ms = Math.max(shown_ms, latest.elapsed_ms ?? 0);
  // the same objects while the step shown is the same, so the charts are not drawn again
  const charts = useMemo(() => nodeCharts(state.nodes, end_ms, shown_ms, latest.nodes ?? []), [state, latest, end_ms, shown_ms]);
  const sync = `nodes-${q.key}`;
  return (
    <div class="stack">
      <p class="note">A node is a machine of the cluster: its cores, its network interface (in and out), its local disk and its memory, the same for every engine. The {v.nodeNoun}s run on its threads, and take turns on its resources. Every chart runs from 0 to {ms(end_ms)}, the same axis for every node; the dashed line is the step shown ({ms(shown_ms)}), so stepping through the query fills them in. Point at a chart: the legend of every chart, on every node, shows each value at that time. Network and disk IO are scaled to the busiest node; CPU to every core busy, memory and disk to the largest capacity.</p>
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
              {c && <div class="ncharts">
                <Chart title="CPU" chart={c.cpu} sync={sync} tour={`ncpu-${nd.node}`} />
                <Chart title="Network" chart={c.network} sync={sync} tour={`nnet-${nd.node}`} />
                <Chart title="Disk IO" chart={c.diskIo} sync={sync} />
                <Chart title="Memory and disk used" chart={c.space} sync={sync} />
              </div>}
              <KV pairs={[["storage read", bytes(nd.bytes.storage_read)], ["network in / out", `${bytes(nd.bytes.network_in)} / ${bytes(nd.bytes.network_out)}`], ["disk read / written", `${bytes(nd.bytes.disk_read)} / ${bytes(nd.bytes.disk_written)}`]]} />
            </div>
          );
        })}
      </div>
      <p class="note">Stop is a failure: the node is gone now, with every {v.nodeNoun} on it and everything in its memory and on its disk. It is not replaced; the {v.schedulerNoun} hears of it and recovers. Only at the latest step, while the query runs.</p>
    </div>
  );
}
