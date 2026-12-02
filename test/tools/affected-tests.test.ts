// The graph behind `npm run test:changed` (tools/affected-tests.ts): which test files a
// change affects, and why. It runs `affectedTests` with no git, first on a small graph
// made here, then on the repository's real files (read with `readSources`, as the
// script reads them).
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { affectedTests, describeAffected, importsOf, READS_AS_TEXT, readSources, RUNS_EVERY_TEST, type Affected } from "../../tools/affected-tests.ts";

/** The selected test files and the changed files each reaches, for `some`; fails on `every`. */
function some(a: Affected): Record<string, readonly string[]> {
  assert.equal(a.kind, "some", `expected a selection, got ${JSON.stringify(a)}`);
  return a.kind === "some" ? Object.fromEntries(a.tests.map((s) => [s.test, s.changed])) : {};
}

describe("importsOf", () => {
  test("static, multi-line, export-from, side-effect, dynamic, type and URL imports, resolved from the importer", () => {
    const text = [
      `import { a } from "./a.ts";`,
      `import {\n  b,\n  c,\n} from "../src/b.ts";`,
      `export * from "./c.ts";`,
      `import "./d.ts";`,
      `const e = await import("./e.ts");`,
      `let f: import("../src/f.ts").F;`,
      `const g = new URL("../fixtures/g.json", import.meta.url);`,
    ].join("\n");
    assert.deepEqual(importsOf("test/x/t.test.ts", text), [
      "test/fixtures/g.json", "test/src/b.ts", "test/src/f.ts", "test/x/a.ts", "test/x/c.ts", "test/x/d.ts", "test/x/e.ts",
    ]);
  });

  test("leaves out packages, node: modules, run-time templates and paths outside the repository", () => {
    const text = [
      `import assert from "node:assert/strict";`,
      `import { h } from "preact";`,
      "const w = new URL(`./worker.js?v=${v}`, import.meta.url);",
      `import { far } from "../../../outside.ts";`,
      `import { q } from "./q.ts?v=1";`,
    ].join("\n");
    assert.deepEqual(importsOf("src/ui/rpc.ts", text), ["src/ui/q.ts"]);
  });
});

describe("affectedTests on a small graph", () => {
  const files = new Map<string, string>([
    ["src/core.ts", ``],
    ["src/ui/app/view.tsx", `import { c } from "../../core.ts";`],
    ["src/ui/app/lazy.ts", ``],
    ["src/api.ts", `import { c } from "./core.ts";\nconst l = await import("./ui/app/lazy.ts");`],
    ["test/helpers/db.ts", `import { api } from "../../src/api.ts";`],
    ["test/fixtures/f.json", `{}`],
    ["test/helpers/fix.ts", `export const F = new URL("../fixtures/f.json", import.meta.url);`],
    ["test/ui/view.test.ts", `import { v } from "../../src/ui/app/view.tsx";`],
    ["test/api/api.test.ts", `import { db } from "../helpers/db.ts";`],
    ["test/api/fix.test.ts", `import { F } from "../helpers/fix.ts";`],
    ["test/core.test.ts", `import { c } from "../src/core.ts";`],
  ]);
  const ALL = ["test/api/api.test.ts", "test/api/fix.test.ts", "test/core.test.ts", "test/ui/view.test.ts"];

  test("a file in src/ui selects exactly the tests that import it, transitively", () => {
    assert.deepEqual(some(affectedTests(files, ["src/ui/app/view.tsx"])), { "test/ui/view.test.ts": ["src/ui/app/view.tsx"] });
  });

  test("a file many reach selects each of them, with the changed file it reaches", () => {
    assert.deepEqual(some(affectedTests(files, ["src/core.ts"])), {
      "test/api/api.test.ts": ["src/core.ts"],
      "test/core.test.ts": ["src/core.ts"],
      "test/ui/view.test.ts": ["src/core.ts"],
    });
  });

  test("a test that reaches a changed file only through a helper and a dynamic import is selected", () => {
    assert.deepEqual(some(affectedTests(files, ["src/ui/app/lazy.ts"])), { "test/api/api.test.ts": ["src/ui/app/lazy.ts"] });
    assert.deepEqual(some(affectedTests(files, ["test/fixtures/f.json"])), { "test/api/fix.test.ts": ["test/fixtures/f.json"] });
  });

  test("a changed test file selects itself; several changed files are all named", () => {
    assert.deepEqual(some(affectedTests(files, ["test/core.test.ts", "src/ui/app/view.tsx", "src/api.ts"])), {
      "test/api/api.test.ts": ["src/api.ts"],
      "test/core.test.ts": ["test/core.test.ts"],
      "test/ui/view.test.ts": ["src/ui/app/view.tsx"],
    });
  });

  test("a deleted file still selects the tests that imported it", () => {
    const without = new Map(files);
    without.delete("src/ui/app/lazy.ts");
    assert.deepEqual(some(affectedTests(without, ["src/ui/app/lazy.ts"])), { "test/api/api.test.ts": ["src/ui/app/lazy.ts"] });
  });

  test("a file no test reaches selects none", () => {
    assert.deepEqual(affectedTests(files, ["README.md"]), { kind: "some", tests: [] });
    assert.deepEqual(affectedTests(files, []), { kind: "some", tests: [] });
  });

  const runsEvery = ["package.json", "package-lock.json", "tsconfig.json", "tools/test.mjs"];
  test("the files that run every test are exactly these", () => {
    assert.deepEqual(RUNS_EVERY_TEST, runsEvery);
  });
  for (const changed of runsEvery) {
    test(`${changed} selects every test file`, () => {
      assert.deepEqual(affectedTests(files, ["README.md", changed]), { kind: "every", changed, tests: ALL });
    });
  }

  test("a test that reads src/ as text is selected by any change under src/, and only by those", () => {
    assert.deepEqual(READS_AS_TEXT, [{ test: "test/architecture.test.ts", dir: "src/" }]);
    const withArch = new Map([...files, ["test/architecture.test.ts", `import { readdirSync } from "node:fs";`]]);
    assert.deepEqual(some(affectedTests(withArch, ["src/ui/app/view.tsx", "src/new.ts"])), {
      "test/architecture.test.ts": ["src/new.ts", "src/ui/app/view.tsx"],
      "test/ui/view.test.ts": ["src/ui/app/view.tsx"],
    });
    assert.deepEqual(some(affectedTests(withArch, ["test/helpers/db.ts", "README.md", "srcx/a.ts"])), { "test/api/api.test.ts": ["test/helpers/db.ts"] });
    // Without the file, the rule selects nothing: it never names a test that isn't there.
    assert.deepEqual(some(affectedTests(files, ["src/new.ts"])), {});
  });

  test("a file in test/helpers/ that no test reaches selects every test file; a placed one does not", () => {
    assert.deepEqual(affectedTests(files, ["test/helpers/new.ts"]), { kind: "every", changed: "test/helpers/new.ts", tests: ALL });
    assert.deepEqual(some(affectedTests(files, ["test/helpers/db.ts"])), { "test/api/api.test.ts": ["test/helpers/db.ts"] });
  });

  test("describeAffected names every file it runs and why, or says nothing runs", () => {
    assert.deepEqual(describeAffected(affectedTests(files, ["src/api.ts"]), "HEAD"), [
      "1 test file reaches a file changed since HEAD:",
      "  test/api/api.test.ts  (reaches src/api.ts)",
    ]);
    assert.deepEqual(describeAffected(affectedTests(files, ["README.md"]), "main"), ["No test file reaches a file changed since main: nothing to run."]);
    assert.deepEqual(describeAffected(affectedTests(files, ["package.json"]), "HEAD"), ["package.json changed since HEAD: it can affect every test, so all 4 test files run."]);
  });
});

describe("affectedTests on the repository's real graph", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const files = readSources(root);
  const tests = [...files.keys()].filter((p) => p.startsWith("test/") && p.endsWith(".test.ts")).sort();

  test("readSources reads the .ts and .tsx files of src/, test/ and tools/, and nothing else", () => {
    assert.ok(tests.length > 30, `found ${tests.length} test files`);
    for (const p of ["test/tools/affected-tests.test.ts", "src/ui/app/tutorial.tsx", "src/node.ts", "tools/affected-tests.ts", "test/helpers/tier.ts"]) assert.ok(files.has(p), p);
    assert.ok(files.get("src/node.ts")?.includes("openDatabase"), "with each file's text");
    assert.deepEqual([...files.keys()].filter((p) => !/^(src|test|tools)\/.*\.(ts|tsx)$/.test(p)), []);
  });

  test("test/architecture.test.ts reads src/ as text, as READS_AS_TEXT says", () => {
    const text = files.get("test/architecture.test.ts") ?? "";
    assert.match(text, /readdirSync/);
    assert.match(text, /join\(root, "src"\)/);
  });

  test("src/ui/app/tutorial.tsx: exactly the tests that import it transitively (none today), and the architecture test", () => {
    // Who imports it: only the workbench's entry point, which no test imports.
    const importers = [...files].filter(([p, t]) => importsOf(p, t).includes("src/ui/app/tutorial.tsx")).map(([p]) => p);
    assert.deepEqual(importers, ["src/ui/main.tsx"]);
    assert.deepEqual(some(affectedTests(files, ["src/ui/app/tutorial.tsx"])), { "test/architecture.test.ts": ["src/ui/app/tutorial.tsx"] });
  });

  test("src/ui/app/charts.ts: exactly its own test, and the architecture test", () => {
    assert.deepEqual(some(affectedTests(files, ["src/ui/app/charts.ts"])), {
      "test/architecture.test.ts": ["src/ui/app/charts.ts"],
      "test/ui/charts.test.ts": ["src/ui/app/charts.ts"],
    });
  });

  test("test/fixtures/golden-kostka.json: the golden test, through its helper's URL", () => {
    assert.deepEqual(some(affectedTests(files, ["test/fixtures/golden-kostka.json"])), { "test/api/golden.test.ts": ["test/fixtures/golden-kostka.json"] });
  });

  test("README.md: none; package.json and an unknown file in test/helpers/: every test file", () => {
    assert.deepEqual(affectedTests(files, ["README.md"]), { kind: "some", tests: [] });
    assert.deepEqual(affectedTests(files, ["package.json"]), { kind: "every", changed: "package.json", tests });
    assert.deepEqual(affectedTests(files, ["test/helpers/unknown.ts"]), { kind: "every", changed: "test/helpers/unknown.ts", tests });
  });

  test("src/node.ts: most test files, as the README says", () => {
    const selected = some(affectedTests(files, ["src/node.ts"]));
    assert.ok(Object.keys(selected).length > tests.length / 2, `${Object.keys(selected).length} of ${tests.length}`);
  });
});
