// How many steps a query takes until it is done, for the recovery tests that stop a
// node after many numbers of steps. A stop is only a stop if it comes before the
// end, so a test lists the steps it stops at from this count, and every step it
// lists is one where the query is still running (runs are deterministic: the same
// query and settings take the same steps).
import assert from "node:assert/strict";
import type { Execution } from "../../src/execution/engine.ts";

/** The most steps a query in the tests may take: more is a run that never ends. */
const MAX_STEPS = 100_000;

/** Steps `e` until it is done, and returns how many steps that took. */
export async function stepsToDone(e: Execution): Promise<number> {
  let steps = 0;
  while (!e.done) {
    assert.ok(steps < MAX_STEPS, `the query was not done after ${MAX_STEPS} steps`);
    await e.step();
    steps++;
  }
  return steps;
}
