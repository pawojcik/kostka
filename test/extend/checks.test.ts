// Checks and tutorials, on a small tutorial made here: runChecks runs a step's checks
// and every earlier step's, in order, reports a check that throws anything as failed
// with its message (and the line, for an extension's error) and goes on, fails every
// check with the install's error when the install fails, and leaves nothing installed
// whatever happened; it loads the tutorial's tables into the Database and the
// reference SQLite (createTable, which the Session uses too, creates one table). A
// failure about rows shows at most 10 of them, and a message is cut at 2 KB. A step's
// starter code goes at its marker, or at the end.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openNodeSqlite } from "../../src/catalog/node-sqlite.ts";
import { lookupFunction } from "../../src/core/functions/index.ts";
import {
  CheckFailure, MAX_MESSAGE_BYTES, MAX_SHOWN_ROWS, createTable, cutMessage, expectRows, referenceRows, type Check, type CheckEnv,
} from "../../src/extend/checks.ts";
import { runChecks } from "../../src/extend/run-checks.ts";
import { addStepStarter, stepMarker, stepOf, type Step, type Tutorial } from "../../src/extend/tutorial.ts";
import { openDatabase } from "../../src/node.ts";

const env = (): CheckEnv => ({ db: openDatabase(), reference: openNodeSqlite() });

/** An extension registering plus_one(int) → int. */
const PLUS_ONE = `export default function install(kostka) {
  kostka.functions.register({ name: "plus_one", category: "math", doc: "x + 1", resolve: kostka.functions.overloads([{ args: ["int"], returns: "int", impl: (x) => {
    if (x === 3) return (null as unknown as { y: number }).y;
    return x + 1;
  } }]) });
}`;

/** A check named `name` that runs `run`. */
const check = (name: string, run: Check["run"]): Check => ({ name, run });

const plusOne = check("plus_one adds one", async (ctx) => {
  expectRows("plus_one", (await ctx.query("select plus_one(x) from t order by x")).rows, [[2], [3]]);
});

function tutorial(steps: readonly (readonly Check[])[], starters: readonly (string | null)[] = []): Tutorial {
  return {
    id: "unit", title: "Unit", summary: "a tutorial for the tests", starter: "starter.ts",
    tables: [{ name: "t", columns: [["x", "int"], ["b", "bool"], ["at", "timestamp"]], rows: [[1, true, 0], [2, false, 86_400_000_000]], fileRows: 1 }],
    exampleTables: [],
    steps: steps.map((checks, i): Step => ({
      title: `step ${i + 1}`, instructions: "", api: [], starter: starters[i] ?? null, solution: `solution-${i + 1}.ts`, checks, example: "select 1",
    })),
  };
}

describe("runChecks", () => {
  test("runs the step's checks after every earlier step's, and reports each", async () => {
    const order: string[] = [];
    const seen = (name: string) => check(name, async () => void order.push(name));
    const t = tutorial([[seen("a"), plusOne], [seen("b")], [seen("c")]]);
    const results = await runChecks(t, 2, PLUS_ONE, env());
    assert.deepEqual(order, ["a", "b"]);
    assert.deepEqual(results, [
      { check: "a", step: 1, status: "passed" },
      { check: "plus_one adds one", step: 1, status: "passed" },
      { check: "b", step: 2, status: "passed" },
    ]);
  });

  test("tells onResult each result as soon as it is known, before the next check runs", async () => {
    const told: string[] = [];
    const seen = (name: string) => check(name, async () => void told.push(`run ${name}`));
    const t = tutorial([[seen("a"), check("fails", async () => {
      throw new CheckFailure("no");
    })], [seen("b")]]);
    const results = await runChecks(t, 2, PLUS_ONE, env(), (r) => told.push(`${r.check} ${r.status}`));
    assert.deepEqual(told, ["run a", "a passed", "fails failed", "run b", "b passed"]);
    assert.equal(results.length, 3);
    // a failed install tells it every result too
    const failedInstall: string[] = [];
    await runChecks(t, 2, "export default 1", env(), (r) => failedInstall.push(`${r.check} ${r.status}`));
    assert.deepEqual(failedInstall, ["a failed", "fails failed", "b failed"]);
  });

  test("a check that throws something other than a CheckFailure fails with its message, and the next ones run", async () => {
    const t = tutorial([[
      check("throws a TypeError", async () => {
        throw new TypeError("no such thing");
      }),
      check("throws a string", async () => {
        throw "just text";
      }),
      check("fails", async () => {
        throw new CheckFailure("expected 1, got 2");
      }),
      check("the function fails in a query", async (ctx) => void (await ctx.query("select plus_one(3) from t"))),
      check("the function fails on the Spark-style engine", async (ctx) => void (await ctx.query("select plus_one(x + 1) from t", "spark"))),
      plusOne,
    ]]);
    const results = await runChecks(t, 1, PLUS_ONE, env());
    assert.deepEqual(results.map((r) => r.status), ["failed", "failed", "failed", "failed", "failed", "passed"]);
    assert.deepEqual(results.slice(0, 3), [
      { check: "throws a TypeError", step: 1, status: "failed", message: "no such thing", line: null },
      { check: "throws a string", step: 1, status: "failed", message: "just text", line: null },
      { check: "fails", step: 1, status: "failed", message: "expected 1, got 2", line: null },
    ]);
    // the extension's line, on both engines
    for (const r of results.slice(3, 5)) {
      assert.ok(r.status === "failed");
      assert.match(r.message, /plus_one \(extension unit, line 3\) failed: Cannot read properties of null/);
      assert.equal(r.line, 3, r.check);
    }
  });

  test("a failed install fails every check with the install's error, and runs none", async () => {
    let ran = 0;
    const counted = check("counted", async () => void ran++);
    const t = tutorial([[counted], [counted, counted]]);
    const results = await runChecks(t, 2, "export default function install(kostka) {\n  kostka.functions.register(;\n}", env());
    assert.equal(ran, 0);
    assert.deepEqual(results.map((r) => [r.step, r.status]), [[1, "failed"], [2, "failed"], [2, "failed"]]);
    for (const r of results) {
      assert.ok(r.status === "failed");
      assert.match(r.message, /^unit does not parse: line 2, column \d+/);
      assert.equal(r.line, 2);
    }
  });

  test("leaves nothing installed, whether the checks passed, failed or the install failed", async () => {
    const twoFunctions = PLUS_ONE.replace("export default function install(kostka) {", `export default function install(kostka) {
  kostka.functions.register({ name: "minus_one", category: "math", doc: "", resolve: kostka.functions.overloads([{ args: ["int"], returns: "int", impl: (x) => x - 1 }]) });`);
    const failing = check("fails", async () => {
      throw new CheckFailure("no");
    });
    const sources: [string, readonly Check[], string][] = [
      ["passed", [plusOne], twoFunctions],
      ["failed", [failing, plusOne], twoFunctions],
      ["install failed", [plusOne], twoFunctions.replace(/\}\s*$/, `  throw new Error("after registering");\n}`)],
    ];
    for (const [what, checks, source] of sources) {
      const results = await runChecks(tutorial([checks]), 1, source, env());
      assert.equal(results.some((r) => r.status === "failed"), what !== "passed", what);
      assert.equal(lookupFunction("plus_one"), undefined, what);
      assert.equal(lookupFunction("minus_one"), undefined, what);
    }
    // and while the checks ran, they were installed
    const during = check("installed", async () => assert.ok(lookupFunction("plus_one") && lookupFunction("minus_one")));
    assert.equal((await runChecks(tutorial([[during]]), 1, twoFunctions, env()))[0]?.status, "passed");
  });

  test("loads the tutorial's tables into the Database, in files of fileRows, and into the reference SQLite", async () => {
    const e = env();
    const tables = check("tables", async (ctx) => {
      assert.equal(ctx.db.files("t").length, 2);
      assert.deepEqual((await ctx.query("select x, b, at from t order by x")).rows, [[1, true, 0], [2, false, 86_400_000_000]]);
      assert.deepEqual(referenceRows(ctx.reference, "select x, b, at from t order by x"), [[1, 1, 0], [2, 0, 86_400_000_000]]);
    });
    const fileRows = e.db.fileRows;
    assert.equal((await runChecks(tutorial([[tables]]), 1, PLUS_ONE, e))[0]?.status, "passed");
    assert.equal(e.db.fileRows, fileRows, "the Database's file rows are as they were");
  });

  test("createTable creates a table with its rows in files of its fileRows; one that exists fails, and either way the Database's fileRows is as it was", async () => {
    const db = openDatabase();
    const fileRows = db.fileRows;
    await createTable(db, { name: "u", columns: [["x", "int"]], rows: [[1], [2], [3]], fileRows: 2 });
    assert.deepEqual(db.files("u").map((f) => f.rowCount), [2, 1]);
    assert.equal(db.fileRows, fileRows);
    await createTable(db, { name: "empty", columns: [["x", "int"]], rows: [] });
    assert.deepEqual(db.files("empty"), [], "no rows, no file");
    await assert.rejects(createTable(db, { name: "u", columns: [["y", "int"]], rows: [[9]], fileRows: 1 }), /exists/);
    assert.equal(db.fileRows, fileRows, "as it was after a failure too");
    assert.deepEqual(db.describe("u").columns.map((c) => c.name), ["x"]);
  });

  test("referenceRows gives SQLite's rows as arrays in column order, and refuses a blob", () => {
    const reference = openNodeSqlite();
    assert.deepEqual(referenceRows(reference, "select 2 as b, 'x' as a, null as c union all select 1, 'y', 1.5 order by b"), [[1, "y", 1.5], [2, "x", null]]);
    assert.throws(() => referenceRows(reference, "select x'00' as b"), /internal error: the reference SQLite gave a blob/);
  });

  test("a step that does not exist is a RangeError", async () => {
    for (const step of [0, 2, 1.5]) {
      await assert.rejects(runChecks(tutorial([[plusOne]]), step, PLUS_ONE, env()), (e) => e instanceof RangeError && e.message === `unit has steps 1 to 1, not ${step}`);
    }
  });
});

describe("what a failure says", () => {
  test("expectRows passes equal rows, and shows at most 10 of the rows that differ", () => {
    expectRows("same", [[1, "a", null]], [[1, "a", null]]);
    const want = Array.from({ length: 15 }, (_, i) => [i]);
    const got = want.map(([i]) => [i === 0 ? 0 : -1]);
    assert.throws(() => expectRows("select n from t", got, want), (e) => {
      assert.ok(e instanceof CheckFailure);
      const lines = e.message.split("\n");
      assert.equal(lines[0], "select n from t");
      assert.equal(lines[1], "14 of 15 rows differ:");
      assert.equal(lines.filter((l) => l.startsWith("  row ")).length, MAX_SHOWN_ROWS);
      assert.equal(lines[2], "  row 2: expected (1), got (-1)");
      assert.equal(lines.at(-1), "  … and 4 more");
      return true;
    });
  });

  test("expectRows says when there are rows missing or too many", () => {
    assert.throws(() => expectRows("q", [[1]], [[1], [2]]), (e) => e instanceof CheckFailure && e.message === "q\n1 rows, expected 2:\n  row 2: expected (2), got no row");
    assert.throws(() => expectRows("q", [[1], ["x"]], [[1]]), (e) => e instanceof CheckFailure && e.message === "q\n2 rows, expected 1:\n  row 2: expected no row, got (\"x\")");
    assert.throws(() => expectRows("q", [[1, 2]], [[1]]), /row 1: expected \(1\), got \(1, 2\)/);
  });

  test("a message is cut at 2 KB of UTF-8, saying so", () => {
    assert.equal(cutMessage("short"), "short");
    const exact = "a".repeat(MAX_MESSAGE_BYTES);
    assert.equal(cutMessage(exact), exact);
    for (const long of ["a".repeat(5000), "ż".repeat(3000), "😀".repeat(1000)]) {
      const cut = cutMessage(long);
      assert.ok(new TextEncoder().encode(cut).length <= MAX_MESSAGE_BYTES, `${long[0]}: ${new TextEncoder().encode(cut).length} bytes`);
      assert.ok(new TextEncoder().encode(cut).length > MAX_MESSAGE_BYTES - 32, "cut near the limit");
      assert.ok(cut.endsWith(" … (cut at 2 KB)"));
      assert.ok(!cut.includes("�"), "no character split");
    }
  });

  test("runChecks cuts a long message, and a long failure about rows", async () => {
    const t = tutorial([[
      check("long", async () => {
        throw new Error("x".repeat(10_000));
      }),
      check("many long rows", async () => expectRows("q", Array.from({ length: 20 }, () => ["y".repeat(500)]), Array.from({ length: 20 }, () => ["z"]))),
    ]]);
    for (const r of await runChecks(t, 1, PLUS_ONE, env())) {
      assert.ok(r.status === "failed");
      assert.ok(new TextEncoder().encode(r.message).length <= MAX_MESSAGE_BYTES, r.check);
      assert.ok(r.message.endsWith("(cut at 2 KB)"), r.check);
    }
  });
});

describe("a step's starter code", () => {
  const t = tutorial([[], [], []], [null, "function stub() {\n  return 0;\n}\n", null]);

  test("replaces the step's marker, keeping the reader's code around it", () => {
    const code = `const a = 1;\n  ${stepMarker(2)}  \nconst b = 2;\n`;
    assert.equal(addStepStarter(t, 2, code), "const a = 1;\nfunction stub() {\n  return 0;\n}\nconst b = 2;\n");
  });

  test("goes at the end when the marker is gone, and only another step's is there", () => {
    const code = `const a = 1;\n${stepMarker(3)}\n`;
    assert.equal(addStepStarter(t, 2, code), `const a = 1;\n${stepMarker(3)}\n\nfunction stub() {\n  return 0;\n}\n`);
  });

  test("a step without starter code leaves the code as it is", () => {
    const code = `const a = 1;\n${stepMarker(3)}\n`;
    assert.equal(addStepStarter(t, 3, code), code);
  });

  test("stepOf gives a step from 1, and a RangeError for one that does not exist", () => {
    assert.equal(stepOf(t, 1).title, "step 1");
    assert.equal(stepOf(t, 3).title, "step 3");
    assert.throws(() => stepOf(t, 4), RangeError);
    assert.throws(() => addStepStarter(t, 0, ""), RangeError);
  });
});
