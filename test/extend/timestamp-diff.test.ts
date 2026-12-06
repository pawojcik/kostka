// The timestamp_diff tutorial: each step's checks fail on its starter code (the
// earlier steps' code taken from the solution) and pass on the reference solution;
// each check fails on a copy of the solution broken the way it is about; and the
// reference solution gives the tutorial's table of calendar values, and the same rows
// as SQLite for fixed units over the trips table, on both engines, with a node
// stopped while the query runs too. And each step's example query (the Learn tab's
// "Try it in a query") runs with that step's solution over a few NYC taxi trips.
// The local test tier runs step 2's starter, step 3's solution and two broken copies.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { openNodeSqlite } from "../../src/catalog/node-sqlite.ts";
import { lookupFunction } from "../../src/core/functions/index.ts";
import { loadTables, referenceRows, type CheckEnv, type CheckResult } from "../../src/extend/checks.ts";
import { runChecks } from "../../src/extend/run-checks.ts";
import { installExtension } from "../../src/extend/extension.ts";
import { addStepStarter } from "../../src/extend/tutorial.ts";
import { TUTORIALS } from "../../src/extend/tutorials/index.ts";
import { CALENDAR_CASES, TABLES, TRIPS_SQL } from "../../src/extend/tutorials/timestamp-diff/checks.ts";
import { TIMESTAMP_DIFF as T } from "../../src/extend/tutorials/timestamp-diff/tutorial.ts";
import { SCHEMA as TAXI_SCHEMA } from "../../src/loaders/taxi/load.ts";
import { openDatabase } from "../../src/node.ts";
import { stepsToDone } from "../helpers/steps.ts";
import { full, pick } from "../helpers/tier.ts";

/** The tutorial's files, by name, as the reader's code is: text. */
const FILES: Readonly<Record<string, string>> = {
  "starter.ts": readFileSync(new URL("../../src/extend/tutorials/timestamp-diff/starter.ts", import.meta.url), "utf8"),
  "solution-1.ts": readFileSync(new URL("../../src/extend/tutorials/timestamp-diff/solution-1.ts", import.meta.url), "utf8"),
  "solution-2.ts": readFileSync(new URL("../../src/extend/tutorials/timestamp-diff/solution-2.ts", import.meta.url), "utf8"),
  "solution.ts": readFileSync(new URL("../../src/extend/tutorials/timestamp-diff/solution.ts", import.meta.url), "utf8"),
};

function file(name: string): string {
  const text = FILES[name];
  assert.ok(text !== undefined, `the test reads ${name}`);
  return text;
}

const SOLUTION = file("solution.ts");
const env = (): CheckEnv => ({ db: openDatabase(), reference: openNodeSqlite() });
const failedOwn = (results: readonly CheckResult[], step: number) => results.filter((r) => r.step === step && r.status === "failed");
const failures = (results: readonly CheckResult[]) => results.filter((r) => r.status === "failed").map((r) => `${r.check}: ${r.status === "failed" ? r.message : ""}`);

test("the tutorial is listed, and names files that exist", () => {
  assert.ok(TUTORIALS.includes(T));
  assert.equal(T.steps.length, 3);
  for (const name of [T.starter, ...T.steps.map((s) => s.solution)]) file(name);
  assert.deepEqual(T.steps.map((s) => s.checks.length), [4, 3, 5]);
  assert.equal(T.steps.at(-1)?.solution, "solution.ts", "the last step's solution is the reference solution");
});

describe("each step", () => {
  // the local tier runs step 2's starter (the earlier step's solution with step 2's
  // starter added) and step 3's solution (which runs every check of every step); the
  // full tier every step's starter and solution
  for (const [i, step] of pick([...T.steps.entries()], [1])) {
    const n = i + 1;
    test(`${n}: the starter code fails one of its own checks, and passes the earlier steps'`, async () => {
      const code = n === 1 ? file(T.starter) : addStepStarter(T, n, file(T.steps[n - 2]!.solution));
      if (step.starter !== null) assert.ok(code.includes(step.starter.trim()), "the step's starter is in the code");
      const results = await runChecks(T, n, code, env());
      assert.equal(results.length, T.steps.slice(0, n).reduce((k, s) => k + s.checks.length, 0));
      assert.ok(failedOwn(results, n).length > 0, `step ${n}: a check of its own failed`);
      assert.deepEqual(results.filter((r) => r.step < n && r.status === "failed"), [], "the earlier steps' checks pass");
    });
  }

  for (const [i, step] of pick([...T.steps.entries()], [2])) {
    const n = i + 1;
    test(`${n}: the reference solution of the step passes every check up to it`, async () => {
      assert.deepEqual(failures(await runChecks(T, n, file(step.solution), env())), []);
    });
  }
});

/** A copy of the solution with `from` (found exactly once) replaced by `to`. */
function broken(from: string, to: string): string {
  const at = SOLUTION.indexOf(from);
  assert.ok(at >= 0 && SOLUTION.indexOf(from, at + 1) < 0, `the solution has ${JSON.stringify(from)} once`);
  return SOLUTION.slice(0, at) + to + SOLUTION.slice(at + from.length);
}

const TRUNC_FIXED = "return Math.trunc((end - start) / us);";
const IMPL = "impl: (unit, start, end) => timestampDiff(unit as string, start as number, end as number)";
const OVERLOAD = `{ args: ["string", "timestamp", "timestamp"], returns: "int",`;

/** One broken copy per check: the check it is about, and the copy. */
const BROKEN: readonly (readonly [check: string, what: string, source: string])[] = [
  ["timestamp_diff is registered as", "returns a float", broken(OVERLOAD, OVERLOAD.replace(`"int"`, `"float"`))],
  ["seconds, minutes, hours", "rounds away from zero", broken(TRUNC_FIXED, "return Math.sign(end - start) * Math.ceil(Math.abs(end - start) / us);")],
  ["an end before the start", "rounds down", broken(TRUNC_FIXED, "return Math.floor((end - start) / us);")],
  ["milliseconds and microseconds", "has no microsecond", broken(`["microsecond", 1], `, "")],
  ["months: one is complete", "the month rule without the day-of-month adjustment", broken("  if (end >= start && endInMonth < startInMonth) months--;\n  if (end < start && endInMonth > startInMonth) months++;\n", "")],
  ["months when the end is before", "adjusts only forward", broken("  if (end < start && endInMonth > startInMonth) months++;\n", "")],
  ["quarters and years", "rounds quarters and years down", broken("Math.trunc(monthsBetween(start, end) / months)", "Math.floor(monthsBetween(start, end) / months)")],
  ["a null argument gives null", "passes nulls to its code", broken(IMPL, "compile: ([unit, start, end]) => (row) => timestampDiff(unit!(row) as string, start!(row) as number, end!(row) as number)")],
  ["a date counts from its midnight", "refuses a date", broken(OVERLOAD, `{ args: ["string", "date", "timestamp"], returns: "int", impl: () => { throw new kostka.errors.ExecutionError("not a date"); } },\n      ${OVERLOAD}`)],
  ["an unknown unit fails", "returns null for an unknown unit", broken("throw new kostka.errors.ExecutionError(`timestamp_diff(): unknown unit '${unit}'; expected one of ${UNITS.join(\", \")}`);", "return null as unknown as number;")],
  ["the unit ignores case", "does not ignore the unit's case", broken("const name = unit.toLowerCase();", "const name = unit;")],
  ["trips grouped by their hours", "counts hours in milliseconds", broken(`["hour", HOUR_US]`, `["hour", HOUR_US / 1000]`)],
];

describe("each check fails on a solution broken the way it is about", () => {
  const all = T.steps.flatMap((s) => s.checks.map((c) => c.name));
  const failedBy = new Map<string, string[]>();
  // the local tier runs two copies: the month rule without its day-of-month
  // adjustment (a wrong value) and null for an unknown unit (no error); the full tier
  // runs one for every check
  const copies = pick(BROKEN, [4, 9]);

  for (const [about, what, source] of copies) {
    test(`${what}: fails "${about}…"`, async () => {
      const results = await runChecks(T, T.steps.length, source, env());
      const target = results.filter((r) => r.check.startsWith(about));
      assert.equal(target.length, 1, `one check is about "${about}"`);
      assert.equal(target[0]!.status, "failed", `${what} fails "${about}"`);
      // the copy installs and is wrong only in part: not a copy that fails to load
      assert.ok(results.filter((r) => r.status === "passed").length >= 6, `${what}: most checks pass (${failures(results).join("; ")})`);
      for (const r of results) if (r.status === "failed") failedBy.set(r.check, [...(failedBy.get(r.check) ?? []), what]);
      assert.equal(lookupFunction("timestamp_diff"), undefined, "uninstalled after");
    });
  }

  test("every check is failed by at least one broken copy", () => {
    assert.equal(BROKEN.length, all.length, "one broken copy per check");
    const checked = full ? all : all.filter((c) => copies.some(([about]) => c.startsWith(about)));
    assert.equal(checked.length, copies.length);
    assert.deepEqual(checked.filter((c) => !failedBy.has(c)), []);
  });
});

test("the checks' other ways to fail: a signature that differs, an error that lists too few units or is not an ExecutionError", async () => {
  const UNKNOWN = "throw new kostka.errors.ExecutionError(`timestamp_diff(): unknown unit '${unit}'; expected one of ${UNITS.join(\", \")}`);";
  // the local tier leaves out the error that names none of the units: the one that
  // leaves out one unit fails the same way
  const cases = pick<readonly [string, string, RegExp]>([
    [broken("signature: \"timestamp_diff(unit string,", "signature: \"timestamp_diff(u string,"), "timestamp_diff is registered", /^its signature is "timestamp_diff\(u string, .*", expected "timestamp_diff\(unit string, /],
    [broken(UNKNOWN, "throw new kostka.errors.ExecutionError(`unknown unit ${unit}; try hour or day`);"), "an unknown unit fails", /failed with "unknown unit fortnight; try hour or day", which does not name microsecond, millisecond, second, minute, week, month, quarter, year$/],
    [broken(UNKNOWN, "throw new kostka.errors.ExecutionError(`unknown unit ${unit}; expected one of ${UNITS.filter((u) => u !== \"second\").join(\", \")}`);"), "an unknown unit fails", /, which does not name second$/],
    [broken(UNKNOWN, "throw new Error(`unknown unit ${unit}`);"), "an unknown unit fails", /^timestamp_diff \(extension timestamp-diff, line \d+\) failed: unknown unit fortnight$/],
  ], [0, 2, 3]);
  for (const [source, about, message] of cases) {
    const results = await runChecks(T, T.steps.length, source, env());
    const r = results.find((x) => x.check.startsWith(about));
    assert.ok(r?.status === "failed", about);
    assert.match(r.message, message);
  }
});

describe("the reference solution", () => {
  /** A Database and SQLite with the tutorial's tables, and the solution installed. */
  async function setup() {
    const e = env();
    await loadTables(T.tables, e);
    return { ...e, extension: await installExtension(SOLUTION, "solution") };
  }

  test("gives the tutorial's table of calendar values, on both engines", async () => {
    const { db, extension } = await setup();
    try {
      const cases = [...CALENDAR_CASES.forward, ...CALENDAR_CASES.backward, ...CALENDAR_CASES.quartersAndYears];
      assert.ok(cases.length >= 20);
      for (const engine of ["kostka", "spark"]) {
        const sql = `select ${cases.map(([expr], i) => `${expr} as c${i}`).join(", ")} from one`;
        assert.deepEqual((await db.query(sql, { engine })).rows, [cases.map(([, want]) => want)], engine);
      }
    } finally {
      extension.uninstall();
    }
  });

  test("gives the same rows as SQLite for every fixed unit over the trips table, on both engines", async () => {
    const { db, reference, extension } = await setup();
    try {
      const units: [string, number][] = [["microsecond", 1], ["millisecond", 1000], ["second", 1e6], ["minute", 6e7], ["hour", 3.6e9], ["day", 8.64e10], ["week", 6.048e11]];
      assert.equal(db.files("trips").length, 2, "trips is in two files");
      for (const [unit, n] of units) {
        const want = referenceRows(reference, `select id, (dropoff - pickup) / ${n} as d from trips order by id`);
        assert.equal(want.length, TABLES.find((t) => t.name === "trips")!.rows.length);
        for (const engine of ["kostka", "spark"]) {
          const got = (await db.query(`select id, timestamp_diff('${unit}', pickup, dropoff) from trips order by id`, { engine })).rows;
          assert.deepEqual(got, want, `${unit} on ${engine}`);
        }
      }
      // the grouped query of the trips check has several groups
      assert.ok((await db.query(TRIPS_SQL)).rows.length >= 4);
    } finally {
      extension.uninstall();
    }
  });

  test("gives the same rows with a node stopped while the query runs, on both engines", async () => {
    const { db, extension } = await setup();
    try {
      for (const engine of ["kostka", "spark"]) {
        const o = { engine, cluster: { nodes: 3, cpu: "model" as const, splitRows: 6 } };
        const clean = db.compile(TRIPS_SQL, o).start();
        const steps = await stepsToDone(clean);
        const want = clean.result();
        // every step before the query is done; the local tier stops at two of them
        const stops = pick(Array.from({ length: steps - 1 }, (_, i) => i + 1), [1, Math.floor(steps / 2)]);
        for (const at of stops) {
          const e = db.compile(TRIPS_SQL, o).start();
          for (let i = 0; i < at; i++) await e.step();
          assert.ok(!e.done, `${engine}: running after ${at} steps`);
          e.stopNode(1 + (at % 2));
          assert.deepEqual(await e.run(), want, `${engine}: node ${1 + (at % 2)} stopped after ${at} steps`);
        }
      }
    } finally {
      extension.uninstall();
    }
  });
});

test("each step's example query runs over the NYC taxi trips with that step's solution, on both engines", async () => {
  const db = openDatabase();
  const columns = TAXI_SCHEMA.trips;
  assert.ok(columns, "the taxi schema has trips");
  await db.createTable("trips", columns);
  const us = (t: string) => Date.parse(`${t}Z`) * 1000;
  const trip = (pickup: string, dropoff: string, miles: number) => [us(pickup), us(dropoff), 1, miles, 1, 2, "card", 10, 2, 0, 12];
  await db.append("trips", [
    trip("2024-01-01T08:00:00", "2024-01-01T08:25:00", 3.1),
    trip("2024-01-01T09:10:00", "2024-01-01T11:05:00", 20.4),
    trip("2024-01-31T23:50:00", "2024-02-01T00:10:00", 4),
  ]);
  const ran: number[] = [];
  for (const [i, step] of T.steps.entries()) {
    const extension = await installExtension(file(step.solution), `step ${i + 1}`);
    try {
      for (const engine of ["kostka", "spark"]) {
        const rows = (await db.query(step.example, { engine })).rows;
        assert.ok(rows.length >= 1, `step ${i + 1}'s example on ${engine} gave no rows`);
      }
      ran.push(i + 1);
    } finally {
      extension.uninstall();
    }
  }
  assert.deepEqual(ran, [1, 2, 3], "every step's example ran");
});
