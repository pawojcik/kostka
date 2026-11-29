// The Nodes tab's charts, as numbers: where each value of a node's series goes on an
// SVG chart. Kept apart from the drawing (nodes.tsx) so it can be tested without a
// browser.
//
// A node's series (cluster/metrics.ts: NodeMetrics) cut the time from 0 to the shown
// step's elapsed time into equal spans of `bucket_ms`, one value per span. A chart's
// time axis runs from 0 to `end_ms`, the same for every node (the latest step's
// elapsed time), so the series of an earlier step fill only part of it, up to the
// line at that step's time. Each span is drawn flat, from its start to its end, at the
// height of its value: 0 at the bottom, `top` at the top. `top` is the highest value
// of the chart's series on all nodes, so nodes can be compared, or the capacity, for
// CPU (every core busy), memory and disk.
//
// `nodeCharts` puts that together: the four charts of every node, on one time axis
// and one scale per chart.

import type { NodeMetrics } from "../../cluster/metrics.ts";

/** A chart's size and scales. */
export interface ChartAxes {
  /** The time at the right edge, ms. */
  readonly end_ms: number;
  /** The value at the top. */
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** A point on the chart: x from the left, y from the top. */
export type ChartPoint = readonly [x: number, y: number];

/** Where time `ms` is on the chart, from the left. Times past `end_ms` stay at the
 * right edge; with no time at all (`end_ms` 0), everything is at the left. */
export function timeX(ms: number, axes: ChartAxes): number {
  if (axes.end_ms <= 0) return 0;
  return (axes.width * Math.min(Math.max(ms, 0), axes.end_ms)) / axes.end_ms;
}

/** Where value `v` is on the chart, from the top. A value over `top` stays at the top;
 * with nothing to scale to (`top` 0), every value is at the bottom. */
export function valueY(v: number, axes: ChartAxes): number {
  if (axes.top <= 0) return axes.height;
  return axes.height - (axes.height * Math.min(Math.max(v, 0), axes.top)) / axes.top;
}

/** The points of one series: two per span, at its start and its end, at its value's
 * height. Span `i` runs from `i * bucket_ms` to `(i + 1) * bucket_ms`. Empty if no
 * time has passed (`bucket_ms` 0). */
export function seriesPoints(values: readonly number[], bucket_ms: number, axes: ChartAxes): ChartPoint[] {
  if (bucket_ms <= 0) return [];
  return values.flatMap((v, i): ChartPoint[] => {
    const y = valueY(v, axes);
    return [[timeX(i * bucket_ms, axes), y], [timeX((i + 1) * bucket_ms, axes), y]];
  });
}

/** The highest value of the given series: the top of a chart that compares them. 0 if
 * they are all empty or 0. */
export function highest(series: readonly (readonly number[])[]): number {
  let top = 0;
  for (const s of series) for (const v of s) if (v > top) top = v;
  return top;
}

/** What a node's charts are drawn from: its series, and its memory and disk
 * capacities (bytes). */
export interface NodeSeries {
  readonly metrics: NodeMetrics;
  readonly memory: { readonly capacity: number };
  readonly disk: { readonly capacity: number };
}

/** A series of a node, by its name in NodeMetrics. */
export type SeriesName = Exclude<keyof NodeMetrics, "bucket_ms">;

/** One line of a chart: which series, the value at the chart's top, and its points. */
export interface ChartLine {
  readonly series: SeriesName;
  readonly top: number;
  readonly points: readonly ChartPoint[];
}

/** A node's four charts, each with its lines. */
export interface NodeCharts {
  /** Busy cores of all cores: the top is 1 (every core busy). */
  readonly cpu: readonly ChartLine[];
  /** Network in and out, bytes per second: the top is the highest of either on any node. */
  readonly network: readonly ChartLine[];
  /** Disk read and write, bytes per second: the top is the highest of either on any node. */
  readonly diskIo: readonly ChartLine[];
  /** Memory and disk used: each against its own capacity. */
  readonly space: readonly ChartLine[];
}

/** The charts of every node, in the order given, on a time axis from 0 to `end_ms`, in
 * a chart of `width` × `height`. `scaleTo` adds series that only set the tops (the
 * latest step's, so the scale stays put while the reader steps back and forth). */
export function nodeCharts(nodes: readonly NodeSeries[], end_ms: number, width: number, height: number, scaleTo: readonly NodeSeries[] = []): NodeCharts[] {
  const all = [...nodes, ...scaleTo];
  const topOf = (names: readonly SeriesName[]) => highest(all.flatMap((nd) => names.map((k) => nd.metrics[k])));
  const network = topOf(["network_in", "network_out"]);
  const diskIo = topOf(["disk_read", "disk_write"]);
  return nodes.map((nd) => {
    const line = (series: SeriesName, top: number): ChartLine =>
      ({ series, top, points: seriesPoints(nd.metrics[series], nd.metrics.bucket_ms, { end_ms, top, width, height }) });
    return {
      cpu: [line("cpu", 1)],
      network: [line("network_in", network), line("network_out", network)],
      diskIo: [line("disk_read", diskIo), line("disk_write", diskIo)],
      space: [line("memory", nd.memory.capacity), line("disk", nd.disk.capacity)],
    };
  });
}

/** An SVG polyline's `points` attribute. */
export function svgPoints(points: readonly ChartPoint[]): string {
  return points.map(([x, y]) => `${round(x)},${round(y)}`).join(" ");
}

const round = (x: number) => Math.round(x * 100) / 100;
