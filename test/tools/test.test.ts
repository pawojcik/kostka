// How the local tier's runner (tools/test.ts) splits the test files into groups: every
// file in exactly one group, the slowest files spread over the groups first, the same
// split on every run; and the table of slow files names only test files that exist.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { readTestFiles } from "../../tools/ci.ts";
import { GROUPS, SLOW_FILES, fileSeconds, localGroups, staleSlowFiles } from "../../tools/test.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

describe("localGroups", () => {
  const slow = new Map([["a", 10], ["b", 6], ["c", 5]]);
  const seconds = (f: string) => slow.get(f) ?? 1;

  test("hands out the files slowest first, each to the group with the fewest seconds so far", () => {
    // a (10) to the first group, b (6) to the second, c (5) to the second (6 < 10),
    // d (1) to the first (10 < 11), and e (1) to the first too: both have 11 then, and
    // a tie goes to the first
    assert.deepEqual(localGroups(["e", "d", "c", "b", "a"], seconds, 2), [["a", "d", "e"], ["b", "c"]]);
  });

  test("two files of the same seconds go in the order of their names, whatever the order given", () => {
    const one = () => 1;
    assert.deepEqual(localGroups(["z", "y", "x"], one, 2), [["x", "z"], ["y"]]);
    assert.deepEqual(localGroups(["x", "z", "y"], one, 2), [["x", "z"], ["y"]]);
  });

  test("fewer files than groups: one group per file, none empty", () => {
    assert.deepEqual(localGroups(["a"], seconds, 4), [["a"]]);
    assert.deepEqual(localGroups([], seconds, 4), []);
  });

  test("a count of groups below 1 is a bug", () => {
    assert.throws(() => localGroups(["a"], seconds, 0), /0 groups; give at least 1/);
  });

  test("the repository's test files: each in exactly one of GROUPS groups, their seconds within the slowest file's of each other", () => {
    const files = readTestFiles(root);
    const groups = localGroups(files, fileSeconds, GROUPS);
    assert.equal(groups.length, GROUPS);
    assert.deepEqual(groups.flat().sort(), [...files]);
    const totals = groups.map((g) => g.reduce((s, f) => s + fileSeconds(f), 0));
    const slowest = Math.max(...files.map(fileSeconds));
    assert.ok(Math.max(...totals) - Math.min(...totals) <= slowest, `group seconds ${totals.join(", ")}`);
  });
});

describe("SLOW_FILES", () => {
  test("names only test files that exist", () => {
    assert.ok(SLOW_FILES.size > 0);
    assert.deepEqual(staleSlowFiles(readTestFiles(root)), []);
  });

  test("a name that is not a test file is reported", () => {
    const files = readTestFiles(root).filter((f) => f !== "test/api/golden.test.ts");
    assert.deepEqual(staleSlowFiles(files), ["test/api/golden.test.ts"]);
  });
});
