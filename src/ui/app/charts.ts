// The Nodes tab's charts, as data: the times, the values in each chart's unit and the
// scales that nodes.tsx gives uPlot to draw. Kept apart from the drawing so it can be
// tested without a browser.
//
// A node's series (cluster/metrics.ts: NodeMetrics) cut the time from 0 to the shown
// step's elapsed time into equal spans of `bucket_ms`, one value per span. A chart
// has one point per span, at the span's start, and one more at the end of the last
// span with the last value again, so a stepped line holds each value from its span's
// start to its end. A chart's time axis runs from 0 to `end_ms`, the same for every
// node (the latest step's elapsed time), so the series of an earlier step fill only
// part of it: past their end comes one last point at `end_ms` with no value, and the
// line stops at the step shown.
//
// The values are in the chart's unit: CPU in % of the node's cores, network and disk
// IO in MB/s, memory and disk used in MB. Each chart's value axis runs from 0 to a
// top shared by every node, so nodes can be compared: 100% for CPU, the highest
// value on any node for network and disk IO, and the largest capacity for memory and
// disk (one axis each: memory on the left, disk on the right).
//
// `nodeCharts` puts that together: the four charts of every node. `pointAt` says
// which point holds the value at the time under the pointer.

import { internal } from "../../core/errors.ts";
import type { NodeMetrics } from "../../cluster/metrics.ts";

/** The bytes in a MB, as the workbench counts them (format.ts: bytes). */
export const MB = 1024 * 1024;

/** What a node's charts are drawn from: its series, and its memory and disk
 * capacities (bytes). */
export interface NodeSeries {
  readonly metrics: NodeMetrics;
  readonly memory: { readonly capacity: number };
  readonly disk: { readonly capacity: number };
}

/** A series of a node, by its name in NodeMetrics. */
export type SeriesName = Exclude<keyof NodeMetrics, "bucket_ms">;

/** A value axis: its key, its unit, the value at its top, and the side it is drawn
 * on. */
export interface ChartScale {
  readonly key: "y" | "y2";
  readonly unit: "%" | "MB/s" | "MB";
  readonly top: number;
  readonly side: "left" | "right";
}

/** One line of a chart: which series, on which value axis, and its values in that
 * axis's unit, one per time of the chart (null where it has no value). */
export interface ChartLine {
  readonly series: SeriesName;
  readonly scale: ChartScale["key"];
  readonly values: readonly (number | null)[];
}

/** One chart: its times (ms, from 0, ascending), its lines on them, its value axes,
 * the right edge of its time axis, the time of the step shown (where its line is
 * drawn), and its series' spans: how many, and how long. */
export interface ChartData {
  readonly times_ms: readonly number[];
  readonly lines: readonly ChartLine[];
  readonly scales: readonly ChartScale[];
  readonly end_ms: number;
  readonly shown_ms: number;
  readonly spans: number;
  readonly bucket_ms: number;
}

/** A node's four charts. */
export interface NodeCharts {
  /** Busy cores of all cores, %: the top is 100%. */
  readonly cpu: ChartData;
  /** Network in and out, MB/s: the top is the highest of either on any node. */
  readonly network: ChartData;
  /** Disk read and write, MB/s: the top is the highest of either on any node. */
  readonly diskIo: ChartData;
  /** Memory used (left axis) and disk used (right axis), MB, each to the largest
   * capacity of any node. */
  readonly space: ChartData;
}

/** The highest value of the given series: the top of a chart that compares them. 0 if
 * they are all empty or 0. */
export function highest(series: readonly (readonly number[])[]): number {
  let top = 0;
  for (const s of series) for (const v of s) if (v > top) top = v;
  return top;
}

/** The times of a node's charts: the start of each of `spans` spans of `bucket_ms`,
 * the end of the last one, and `end_ms` if it is later. With no spans, 0 and
 * `end_ms`. */
export function chartTimes(spans: number, bucket_ms: number, end_ms: number): number[] {
  const times = spans > 0 ? Array.from({ length: spans + 1 }, (_, i) => i * bucket_ms) : [0];
  const last = times[times.length - 1] ?? 0;
  // The last span ends at the shown step's time, which is `end_ms` at the latest step:
  // only a later `end_ms` (by more than rounding) adds a point.
  if (end_ms - last > 1e-9 * end_ms) times.push(end_ms);
  return times;
}

/** A series' values on its chart's times (`chartTimes(values.length, …)`), each
 * multiplied by `factor` (to the axis's unit): one per span, the last one again at
 * the end of the last span, and null at `end_ms` if the times go on past the series.
 * With no values, null at every time. */
export function chartValues(values: readonly number[], times: readonly number[], factor: number): (number | null)[] {
  const out: (number | null)[] = values.map((v) => v * factor);
  const last = out[out.length - 1];
  if (last !== undefined) out.push(last);
  while (out.length < times.length) out.push(null);
  if (out.length !== times.length) throw internal(`a chart's series has ${values.length} values for ${times.length} times: chartTimes must be given its number of spans`);
  return out;
}

/** The index of the point that holds the value at time `t_ms` on `chart`: the span
 * it falls in (the end of the last span is in it), or, past the end of the series,
 * the last point, which has no value. Null for a time outside the time axis. */
export function pointAt(chart: Pick<ChartData, "times_ms" | "spans" | "bucket_ms">, t_ms: number): number | null {
  const last_ms = chart.times_ms[chart.times_ms.length - 1];
  if (last_ms === undefined || t_ms < 0 || t_ms > last_ms) return null;
  if (chart.spans > 0 && t_ms <= chart.spans * chart.bucket_ms) return Math.min(Math.floor(t_ms / chart.bucket_ms), chart.spans - 1);
  return chart.times_ms.length - 1;
}

/** The charts of every node, in the order given, on a time axis from 0 to `end_ms`,
 * with the step's line at `shown_ms`. `scaleTo` adds series that only set the tops
 * (the latest step's, so the scale stays put while the reader steps back and forth). */
export function nodeCharts(nodes: readonly NodeSeries[], end_ms: number, shown_ms: number, scaleTo: readonly NodeSeries[] = []): NodeCharts[] {
  const all = [...nodes, ...scaleTo];
  const topOf = (names: readonly SeriesName[]) => highest(all.flatMap((nd) => names.map((k) => nd.metrics[k]))) / MB;
  const cpu: ChartScale = { key: "y", unit: "%", top: 100, side: "left" };
  const network: ChartScale = { key: "y", unit: "MB/s", top: topOf(["network_in", "network_out"]), side: "left" };
  const diskIo: ChartScale = { key: "y", unit: "MB/s", top: topOf(["disk_read", "disk_write"]), side: "left" };
  const memory: ChartScale = { key: "y", unit: "MB", top: highest([all.map((nd) => nd.memory.capacity)]) / MB, side: "left" };
  const disk: ChartScale = { key: "y2", unit: "MB", top: highest([all.map((nd) => nd.disk.capacity)]) / MB, side: "right" };
  return nodes.map((nd) => {
    const m = nd.metrics;
    // no time passed yet: no spans, whatever the series' length
    const spans = m.bucket_ms > 0 ? m.cpu.length : 0;
    const times_ms = chartTimes(spans, m.bucket_ms, end_ms);
    const line = (series: SeriesName, scale: ChartScale, factor: number): ChartLine =>
      ({ series, scale: scale.key, values: chartValues(spans > 0 ? m[series] : [], times_ms, factor) });
    const chart = (lines: readonly ChartLine[], scales: readonly ChartScale[]): ChartData =>
      ({ times_ms, lines, scales, end_ms, shown_ms, spans, bucket_ms: m.bucket_ms });
    return {
      cpu: chart([line("cpu", cpu, 100)], [cpu]),
      network: chart([line("network_in", network, 1 / MB), line("network_out", network, 1 / MB)], [network]),
      diskIo: chart([line("disk_read", diskIo, 1 / MB), line("disk_write", diskIo, 1 / MB)], [diskIo]),
      space: chart([line("memory", memory, 1 / MB), line("disk", disk, 1 / MB)], [memory, disk]),
    };
  });
}
