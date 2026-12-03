// How CI splits its checks into jobs (tools/ci.ts): every test file is in exactly one
// group, a file in no group or in two is reported, and every configuration of the
// model is a job. First on files made up here, then on the repository's test files.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { readConfigs, readTestFiles, TEST_GROUPS, TLA_EXTRA_JOBS, testGroups, tlaJobs } from "../../tools/ci.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

describe("testGroups", () => {
  const groups = [
    { name: "a", paths: ["test/a/"] },
    { name: "b", paths: ["test/b/", "test/top.test.ts"] },
  ];

  test("places each file in the group of its folder or of its path", () => {
    const placed = testGroups(["test/b/y.test.ts", "test/a/x.test.ts", "test/top.test.ts", "test/a/deep/z.test.ts"], groups);
    assert.deepEqual(placed.problems, []);
    assert.deepEqual(Object.fromEntries(placed.files), {
      a: ["test/a/deep/z.test.ts", "test/a/x.test.ts"],
      b: ["test/b/y.test.ts", "test/top.test.ts"],
    });
  });

  test("a folder's path does not hold a file whose name only starts the same", () => {
    const placed = testGroups(["test/a/x.test.ts", "test/b/y.test.ts", "test/top.test.ts", "test/top.test.ts.bak/q.test.ts"], groups);
    assert.equal(placed.problems.length, 1);
    assert.match(placed.problems[0] ?? "", /^test\/top\.test\.ts\.bak\/q\.test\.ts is in no group/);
  });

  test("reports a file in no group", () => {
    const placed = testGroups(["test/a/x.test.ts", "test/b/y.test.ts", "test/top.test.ts", "test/c/new.test.ts"], groups);
    assert.deepEqual(placed.problems.length, 1);
    assert.match(placed.problems[0] ?? "", /^test\/c\/new\.test\.ts is in no group/);
  });

  test("reports a file in two groups", () => {
    const placed = testGroups(["test/a/x.test.ts", "test/b/y.test.ts", "test/top.test.ts"], [...groups, { name: "c", paths: ["test/a/x.test.ts"] }]);
    assert.deepEqual(placed.problems, ["test/a/x.test.ts is in 2 groups (a, c): keep it in one in TEST_GROUPS (tools/ci.ts), or CI runs it twice"]);
  });

  test("reports a group with no file", () => {
    const placed = testGroups(["test/a/x.test.ts", "test/top.test.ts"], groups.map((g) => (g.name === "b" ? { name: "b", paths: ["test/top.test.ts"] } : g)).concat([{ name: "empty", paths: ["test/gone/"] }]));
    assert.deepEqual(placed.problems, ["the group empty has no test file: remove it from TEST_GROUPS (tools/ci.ts), or fix its paths"]);
  });
});

describe("the repository's CI jobs", () => {
  const testFiles = readTestFiles(root);

  test("every test file is in exactly one of at least 3 groups", () => {
    assert.ok(TEST_GROUPS.length >= 3, `CI runs the full tier as ${TEST_GROUPS.length} jobs, and should run at least 3`);
    const placed = testGroups(testFiles, TEST_GROUPS);
    assert.deepEqual(placed.problems, []);
    const all = [...placed.files.values()].flat().sort();
    assert.deepEqual(all, [...testFiles].sort());
    assert.ok(all.includes("test/tools/ci.test.ts"), "this file is one of the files placed");
  });

  test("every configuration of the model is a job, and the traces and the mutations are jobs of their own", () => {
    const configs = readConfigs(root);
    assert.ok(configs.includes("MCScan"), "the configurations are read from tla/");
    const jobs = tlaJobs(configs);
    for (const c of configs) assert.equal(jobs.filter((j) => j === c).length, 1, `${c} is one job`);
    assert.deepEqual(jobs.slice(configs.length), [...TLA_EXTRA_JOBS]);
    assert.deepEqual([...TLA_EXTRA_JOBS], ["--traces", "--mutations"]);
  });
});
