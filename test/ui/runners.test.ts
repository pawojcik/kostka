// A runner's time on the Workers and Executors tabs (src/ui/app/runners.ts): the
// units it ran, their time from start to end, and their time by category, summed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeByRunner, type RunnerUnit } from "../../src/ui/app/runners.ts";

const units: (RunnerUnit & { worker: number })[] = [
  { worker: 0, start_ms: 0, end_ms: 10, time_ms: { cpu: 6, network: 4 } },
  { worker: 1, start_ms: 2, end_ms: 5, time_ms: { cpu: 3 } },
  { worker: 0, start_ms: 10, end_ms: 25, time_ms: { cpu: 5, storage: 7, network: 3 } },
];

test("sums only the runner's own units", () => {
  assert.deepEqual(timeByRunner(units, (u) => u.worker === 0), { runs: 2, busy: 25, tm: { cpu: 11, network: 7, storage: 7 } });
  assert.deepEqual(timeByRunner(units, (u) => u.worker === 1), { runs: 1, busy: 3, tm: { cpu: 3 } });
});

test("a runner with no units ran nothing", () => {
  assert.deepEqual(timeByRunner(units, (u) => u.worker === 2), { runs: 0, busy: 0, tm: {} });
});
