// The Nodes tab's charts (src/ui/app/charts.ts): span i of a series is drawn from its
// start to its end on a time axis shared by every node, at a height scaled to the
// highest value on any node, or to the capacity for CPU, memory and disk.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { highest, nodeCharts, seriesPoints, svgPoints, timeX, valueY, type NodeSeries } from "../../src/ui/app/charts.ts";
import type { NodeMetrics } from "../../src/cluster/metrics.ts";

const axes = { end_ms: 100, top: 10, width: 200, height: 50 };

function metrics(bucket_ms: number, values: Partial<Omit<NodeMetrics, "bucket_ms">>, spans: number): NodeMetrics {
  const zero = new Array<number>(spans).fill(0);
  return { bucket_ms, cpu: zero, network_in: zero, network_out: zero, disk_read: zero, disk_write: zero, memory: zero, disk: zero, ...values };
}

describe("chart points", () => {
  test("span i goes from i × bucket to (i + 1) × bucket, at its value's height", () => {
    assert.deepEqual(seriesPoints([0, 5, 10], 25, axes), [
      [0, 50], [50, 50],
      [50, 25], [100, 25],
      [100, 0], [150, 0],
    ]);
  });

  test("an earlier step's series fill the axis only up to its time", () => {
    // 4 spans of 10 ms on a 100 ms axis end at 40 ms: 80 of 200
    const pts = seriesPoints([1, 1, 1, 1], 10, axes);
    assert.equal(pts.at(-1)?.[0], 80);
  });

  test("values and times outside the axes stay on the chart", () => {
    assert.equal(valueY(25, axes), 0);
    assert.equal(valueY(-1, axes), 50);
    assert.equal(timeX(250, axes), 200);
    assert.equal(valueY(3, { ...axes, top: 0 }), 50, "nothing to scale to: at the bottom");
    assert.equal(timeX(3, { ...axes, end_ms: 0 }), 0);
    assert.deepEqual(seriesPoints([1, 2], 0, axes), [], "no time has passed");
  });

  test("highest is the highest value of every series", () => {
    assert.equal(highest([[1, 7], [3], []]), 7);
    assert.equal(highest([]), 0);
  });

  test("svgPoints rounds to hundredths", () => {
    assert.equal(svgPoints([[1 / 3, 2], [4, 5.556]]), "0.33,2 4,5.56");
  });
});

describe("a node's charts", () => {
  const a: NodeSeries = { metrics: metrics(50, { cpu: [0.5, 1], network_in: [100, 0], network_out: [0, 300], disk_read: [20, 0], memory: [256, 512], disk: [0, 1000] }, 2), memory: { capacity: 1024 }, disk: { capacity: 4000 } };
  const b: NodeSeries = { metrics: metrics(50, { network_in: [600, 0], disk_write: [0, 40] }, 2), memory: { capacity: 1024 }, disk: { capacity: 4000 } };
  const [ca, cb] = nodeCharts([a, b], 100, 200, 50);

  test("CPU is scaled to every core busy", () => {
    assert.equal(ca?.cpu[0]?.top, 1);
    assert.deepEqual(ca?.cpu[0]?.points, [[0, 25], [100, 25], [100, 0], [200, 0]]);
  });

  test("network and disk IO are scaled to the highest value on any node", () => {
    assert.deepEqual(ca?.network.map((l) => [l.series, l.top]), [["network_in", 600], ["network_out", 600]]);
    assert.deepEqual(cb?.network.map((l) => l.top), [600, 600]);
    // node a's 300 B/s out is half of node b's 600 B/s in
    assert.equal(ca?.network[1]?.points[2]?.[1], 25);
    assert.deepEqual(ca?.diskIo.map((l) => [l.series, l.top]), [["disk_read", 40], ["disk_write", 40]]);
    assert.equal(ca?.diskIo[0]?.points[0]?.[1], 25);
  });

  test("memory and disk used are scaled to their capacities", () => {
    assert.deepEqual(ca?.space.map((l) => [l.series, l.top]), [["memory", 1024], ["disk", 4000]]);
    assert.equal(ca?.space[0]?.points[2]?.[1], 25, "512 of 1024 bytes: half way up");
    assert.equal(ca?.space[1]?.points[2]?.[1], 37.5, "1000 of 4000 bytes: a quarter up");
  });

  test("series that only set the scale do not get charts", () => {
    const later: NodeSeries = { ...b, metrics: metrics(100, { network_in: [1200] }, 1) };
    const charts = nodeCharts([a], 100, 200, 50, [later]);
    assert.equal(charts.length, 1);
    assert.equal(charts[0]?.network[0]?.top, 1200);
  });
});
