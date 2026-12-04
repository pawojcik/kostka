// The Nodes tab's charts (src/ui/app/charts.ts): what uPlot is given. A point per span
// at its start and one at the end of the last span, on a time axis shared by every
// node; values in the chart's unit, on value axes shared by every node (the highest
// value on any node, or 100% and the largest capacity); the step's line; and the
// point that holds the value at the time under the pointer.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { chartTimes, chartValues, highest, MB, nodeCharts, pointAt, type NodeSeries } from "../../src/ui/app/charts.ts";
import type { NodeMetrics } from "../../src/cluster/metrics.ts";

function metrics(bucket_ms: number, values: Partial<Omit<NodeMetrics, "bucket_ms">>, spans: number): NodeMetrics {
  const zero = new Array<number>(spans).fill(0);
  return { bucket_ms, cpu: zero, network_in: zero, network_out: zero, disk_read: zero, disk_write: zero, memory: zero, disk: zero, ...values };
}

describe("chart times and values", () => {
  test("a point at each span's start and one at the end of the last span", () => {
    assert.deepEqual(chartTimes(3, 25, 75), [0, 25, 50, 75]);
    assert.deepEqual(chartValues([1, 2, 3], [0, 25, 50, 75], 10), [10, 20, 30, 30], "the last value again at the end");
  });

  test("an earlier step's series end at its time, with a point with no value at the axis's end", () => {
    assert.deepEqual(chartTimes(2, 10, 100), [0, 10, 20, 100]);
    assert.deepEqual(chartValues([5, 6], [0, 10, 20, 100], 1), [5, 6, 6, null]);
  });

  test("an end that differs from the last span's end only by rounding adds no point", () => {
    // 120 spans of 61.05 / 120 ms end at 61.04999999999999, a little before 61.05
    const times = chartTimes(120, 61.05 / 120, 61.05);
    assert.ok((times[120] ?? 0) < 61.05, "the case rounds down");
    assert.equal(times.length, 121);
  });

  test("no time passed: a point at 0 and one at the end, with no values", () => {
    assert.deepEqual(chartTimes(0, 0, 40), [0, 40]);
    assert.deepEqual(chartTimes(0, 0, 0), [0]);
    assert.deepEqual(chartValues([], [0, 40], 1), [null, null]);
  });

  test("values that don't fit the times are a bug", () => {
    assert.throws(() => chartValues([1, 2, 3], [0, 10], 1), /3 values for 2 times/);
  });

  test("highest is the highest value of every series", () => {
    assert.equal(highest([[1, 7], [3], []]), 7);
    assert.equal(highest([]), 0);
  });
});

describe("the point under the pointer", () => {
  // 3 spans of 10 ms, then the axis goes on to 50 ms
  const chart = { times_ms: chartTimes(3, 10, 50), spans: 3, bucket_ms: 10 };

  test("a time in a span is that span's point", () => {
    assert.equal(pointAt(chart, 0), 0);
    assert.equal(pointAt(chart, 9.9), 0);
    assert.equal(pointAt(chart, 10), 1, "a span's start is in it");
    assert.equal(pointAt(chart, 25), 2);
  });

  test("the end of the last span is in it", () => {
    assert.equal(pointAt(chart, 30), 2);
  });

  test("past the series, the last point, which has no value", () => {
    assert.equal(pointAt(chart, 30.1), 4);
    assert.equal(pointAt(chart, 50), 4);
    assert.equal(chartValues([1, 2, 3], chart.times_ms, 1)[4], null);
  });

  test("outside the time axis, no point", () => {
    assert.equal(pointAt(chart, -1), null);
    assert.equal(pointAt(chart, 51), null);
    assert.equal(pointAt({ times_ms: [], spans: 0, bucket_ms: 0 }, 0), null);
  });

  test("with no spans, every time is the last point", () => {
    assert.equal(pointAt({ times_ms: [0, 40], spans: 0, bucket_ms: 0 }, 20), 1);
    assert.equal(pointAt({ times_ms: [0], spans: 0, bucket_ms: 0 }, 0), 0);
  });
});

describe("a node's charts", () => {
  const a: NodeSeries = { metrics: metrics(50, { cpu: [0.5, 1], network_in: [MB, 0], network_out: [0, 3 * MB], disk_read: [2 * MB, 0], memory: [256 * MB, 512 * MB], disk: [0, 1000 * MB] }, 2), memory: { capacity: 1024 * MB }, disk: { capacity: 4000 * MB } };
  const b: NodeSeries = { metrics: metrics(50, { network_in: [6 * MB, 0], disk_write: [0, 4 * MB] }, 2), memory: { capacity: 2048 * MB }, disk: { capacity: 3000 * MB } };
  const [ca, cb] = nodeCharts([a, b], 100, 100, []);

  test("every chart has the same times, to the end of the time axis, and the step's line", () => {
    for (const c of [ca, cb]) for (const chart of [c?.cpu, c?.network, c?.diskIo, c?.space]) {
      assert.deepEqual(chart?.times_ms, [0, 50, 100]);
      assert.equal(chart?.end_ms, 100);
      assert.equal(chart?.shown_ms, 100);
      assert.equal(chart?.spans, 2);
      assert.equal(chart?.bucket_ms, 50);
    }
  });

  test("CPU is in % of the cores, to 100%", () => {
    assert.deepEqual(ca?.cpu.scales, [{ key: "y", unit: "%", top: 100, side: "left" }]);
    assert.deepEqual(ca?.cpu.lines, [{ series: "cpu", scale: "y", values: [50, 100, 100] }]);
  });

  test("network and disk IO are in MB/s, to the highest value on any node", () => {
    assert.deepEqual(ca?.network.scales, [{ key: "y", unit: "MB/s", top: 6, side: "left" }]);
    assert.deepEqual(cb?.network.scales, ca?.network.scales, "the same scale on every node");
    assert.deepEqual(ca?.network.lines.map((l) => [l.series, l.values]), [["network_in", [1, 0, 0]], ["network_out", [0, 3, 3]]]);
    assert.deepEqual(ca?.diskIo.scales, [{ key: "y", unit: "MB/s", top: 4, side: "left" }]);
    assert.deepEqual(cb?.diskIo.lines.map((l) => [l.series, l.values]), [["disk_read", [0, 0, 0]], ["disk_write", [0, 4, 4]]]);
  });

  test("memory and disk used are in MB, each on its own axis, to the largest capacity", () => {
    assert.deepEqual(ca?.space.scales, [{ key: "y", unit: "MB", top: 2048, side: "left" }, { key: "y2", unit: "MB", top: 4000, side: "right" }]);
    assert.deepEqual(cb?.space.scales, ca?.space.scales, "the same scales on every node");
    assert.deepEqual(ca?.space.lines.map((l) => [l.series, l.scale, l.values]), [["memory", "y", [256, 512, 512]], ["disk", "y2", [0, 1000, 1000]]]);
  });

  test("an earlier step's series end at the step shown, on the latest step's axis and scales", () => {
    // at an earlier step, 40 ms in: 2 spans of 20 ms; the latest step is at 100 ms
    const earlier: NodeSeries = { ...a, metrics: metrics(20, { network_in: [MB, 2 * MB] }, 2) };
    const latest: NodeSeries = { ...a, metrics: metrics(50, { network_in: [8 * MB, 0] }, 2) };
    const [c] = nodeCharts([earlier], 100, 40, [latest]);
    assert.equal(c?.network.shown_ms, 40);
    assert.deepEqual(c?.network.times_ms, [0, 20, 40, 100]);
    assert.deepEqual(c?.network.lines[0]?.values, [1, 2, 2, null], "nothing past the step shown");
    assert.equal(c?.network.scales[0]?.top, 8, "the latest step's highest value sets the top");
    assert.ok(c);
    assert.equal(pointAt(c.network, 70), 3, "past the step shown: the point with no value");
  });

  test("series that only set the scale do not get charts", () => {
    const later: NodeSeries = { ...b, metrics: metrics(100, { network_in: [12 * MB] }, 1) };
    const charts = nodeCharts([a], 100, 100, [later]);
    assert.equal(charts.length, 1);
    assert.equal(charts[0]?.network.scales[0]?.top, 12);
  });

  test("before any time passed, the charts have no values", () => {
    const [c] = nodeCharts([{ ...a, metrics: metrics(0, {}, 120) }], 0, 0);
    assert.deepEqual(c?.cpu.times_ms, [0]);
    assert.deepEqual(c?.cpu.lines[0]?.values, [null]);
    assert.equal(c?.cpu.spans, 0);
  });
});
