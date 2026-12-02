// The test tiers (test/helpers/tier.ts): `full` follows KOSTKA_TESTS, and `pick`
// returns every case in the full tier and exactly the named ones in the local tier,
// the same on every call. It runs in both tiers, and checks both through `inFull`.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { full, pick } from "./tier.ts";

const CASES = ["a", "b", "c", "d", "e"] as const;

describe("test tiers", () => {
  test("full is true exactly when KOSTKA_TESTS is \"full\"", () => {
    assert.equal(full, process.env.KOSTKA_TESTS === "full");
  });

  test("the full tier: every case, in order, whatever the local tier names", () => {
    assert.deepEqual(pick(CASES, [1], true), CASES);
    assert.deepEqual(pick(CASES, (c) => c === "e", true), CASES);
  });

  test("the local tier: exactly the named cases, in their order in the list", () => {
    assert.deepEqual(pick(CASES, [3, 0], false), ["a", "d"]);
    assert.deepEqual(pick(CASES, (c, i) => c === "b" || i === 4, false), ["b", "e"]);
  });

  test("the same cases on every call", () => {
    for (const inFull of [true, false]) {
      const first = pick(CASES, [0, 2], inFull);
      for (let i = 0; i < 5; i++) assert.deepEqual(pick(CASES, [0, 2], inFull), first);
    }
  });

  test("the current tier by default", () => {
    assert.deepEqual(pick(CASES, [2]), full ? CASES : ["c"]);
  });

  test("an index that is not a case, or a local tier with no case, is a bug in the test", () => {
    for (const inFull of [true, false]) {
      assert.throws(() => pick(CASES, [5], inFull), /pick: case 5 is not one of the 5 cases/);
      assert.throws(() => pick(CASES, [-1], inFull), /pick: case -1 is not one of the 5 cases/);
    }
    assert.throws(() => pick(CASES, [], false), /the local tier keeps no case/);
    assert.throws(() => pick(CASES, () => false, false), /the local tier keeps no case/);
  });
});
