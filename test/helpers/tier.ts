// The test tier a run is in, and the cases a test runs in it. There are two tiers:
// - the full tier (KOSTKA_TESTS=full, as `npm run test:full` and CI set it) runs
//   every case of every test;
// - the local tier (`npm test`, any other value) runs a small, fixed part of the
//   large matrices of cases, so a run on a small machine takes under a minute.
// A test picks its cases with `pick`, naming the ones the local tier keeps next to
// the full list, so the choice is visible where the cases are. The choice is fixed,
// never random: every run of a tier runs the same cases.
import assert from "node:assert/strict";

/** True in the full tier: when the environment variable KOSTKA_TESTS is "full". */
export const full: boolean = process.env.KOSTKA_TESTS === "full";

/** Which cases the local tier keeps: their indexes in the full list, or a test. */
export type LocalCases<T> = readonly number[] | ((c: T, i: number) => boolean);

/** The cases to run in this tier: all of `cases` in the full tier, and only those
 * `local` names in the local tier, in their order in `cases`. The local tier keeps at
 * least one case, and every index it names must be in `cases`: a wrong index is a
 * bug in the test, not a case to skip. `inFull` says which tier to pick for (the
 * current one by default). */
export function pick<T>(cases: readonly T[], local: LocalCases<T>, inFull: boolean = full): readonly T[] {
  if (typeof local !== "function") {
    for (const i of local) assert.ok(Number.isInteger(i) && i >= 0 && i < cases.length, `pick: case ${i} is not one of the ${cases.length} cases`);
  }
  if (inFull) return cases;
  const keep = typeof local === "function" ? local : (_: T, i: number) => local.includes(i);
  const picked = cases.filter((c, i) => keep(c, i));
  assert.ok(picked.length > 0, "pick: the local tier keeps no case; name at least one");
  return picked;
}
