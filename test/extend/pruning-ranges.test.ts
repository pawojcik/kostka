// The pruning_ranges tutorial: each step's checks fail on its starter code (the
// earlier steps' code taken from the solution) and pass on the reference solution,
// with no other extension installed; each check fails on a copy of the solution broken
// the way it is about, and that copy passes every other check of its step; a rule with
// no fixpoint guard fails the fixpoint check with kostka's error; each case of the
// checks keeps fewer files than without the rule, or the files it says, and a case's
// rows without the rule are checked too; the example rule of step 1 works; the reference
// solution makes date_trunc('day', pickup_time) = date '2024-01-15' read at most 2
// of the NYC taxi trips' 13 files (full tier: loading them takes seconds); each step's
// example query runs over a few taxi trips and zones, with the rule's rewrite in its
// plan steps; and the tutorial opens on the Learn tab with no other tutorial passed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { openNodeSqlite } from "../../src/catalog/node-sqlite.ts";
import { loadTables, referenceRows, type CheckEnv, type CheckResult } from "../../src/extend/checks.ts";
import { installExtension } from "../../src/extend/extension.ts";
import { runChecks } from "../../src/extend/run-checks.ts";
import { addStepStarter } from "../../src/extend/tutorial.ts";
import { TUTORIALS } from "../../src/extend/tutorials/index.ts";
import * as C from "../../src/extend/tutorials/pruning-ranges/checks.ts";
import { PRUNING_RANGES as T } from "../../src/extend/tutorials/pruning-ranges/tutorial.ts";
import { FILES as TAXI_FILES, SCHEMA as TAXI_SCHEMA } from "../../src/loaders/taxi/load.ts";
import { openDatabase } from "../../src/node.ts";
import { BUILT_IN_RULES, allRules } from "../../src/sql/optimizer/rules.ts";
import { Scan, explain, type PlanNode } from "../../src/sql/plan.ts";
import { compareStrings } from "../../src/core/types.ts";
import { currentStep, freshState, readState, stepStatus, writeState, type KeyValueStore } from "../../src/ui/app/learn-state.ts";
import { TIMESTAMP_DIFF } from "../../src/extend/tutorials/timestamp-diff/tutorial.ts";
import { full, pick } from "../helpers/tier.ts";

const dir = new URL("../../src/extend/tutorials/pruning-ranges/", import.meta.url);
/** The tutorial's files, by name, as the reader's code is: text. */
const FILES: Readonly<Record<string, string>> = Object.fromEntries(
  ["starter.ts", "solution-1.ts", "solution-2.ts", "solution.ts"].map((name) => [name, readFileSync(new URL(name, dir), "utf8")]),
);

function file(name: string): string {
  const text = FILES[name];
  assert.ok(text !== undefined, `the test reads ${name}`);
  return text;
}

const SOLUTION = file("solution.ts");
const builtIns = () => BUILT_IN_RULES.map((r) => r.name);
const env = (): CheckEnv => ({ db: openDatabase(), reference: openNodeSqlite() });
const failures = (results: readonly CheckResult[]) => results.filter((r) => r.status === "failed").map((r) => `${r.check}: ${r.status === "failed" ? r.message : ""}`);

test("the tutorial is listed after timestamp_diff, and names files that exist", () => {
  assert.deepEqual(TUTORIALS.map((t) => t.id).slice(0, 2), ["timestamp-diff", "pruning-ranges"]);
  assert.equal(T.steps.length, 3);
  for (const name of [T.starter, ...T.steps.map((s) => s.solution)]) file(name);
  assert.deepEqual(T.steps.map((s) => s.checks.length), [6, 2, 5]);
  assert.equal(T.steps.at(-1)?.solution, "solution.ts", "the last step's solution is the reference solution");
});

describe("each step", () => {
  // the local tier runs step 1's starter only (the broken copy below passes five of
  // step 1's checks); the full tier every step's starter and solution
  for (const [i, step] of pick([...T.steps.entries()], [0])) {
    const n = i + 1;
    test(`${n}: the starter code fails one of its own checks, and passes the earlier steps'`, async () => {
      const code = n === 1 ? file(T.starter) : addStepStarter(T, n, file(T.steps[n - 2]!.solution));
      if (step.starter !== null) assert.ok(code.includes(step.starter.trim()), "the step's starter is in the code");
      const results = await runChecks(T, n, code, env());
      assert.equal(results.length, T.steps.slice(0, n).reduce((k, s) => k + s.checks.length, 0));
      assert.ok(results.some((r) => r.step === n && r.status === "failed"), `step ${n}: a check of its own failed`);
      assert.deepEqual(results.filter((r) => r.step < n && r.status === "failed"), [], "the earlier steps' checks pass");
    });

    if (full) test(`${n}: the reference solution of the step passes every check up to it, with no other extension installed`, async () => {
      assert.deepEqual(allRules().map((r) => r.name), builtIns(), "no other extension's rule is registered");
      assert.deepEqual(failures(await runChecks(T, n, file(step.solution), env())), []);
      assert.deepEqual(allRules().map((r) => r.name), builtIns(), "uninstalled after");
    });
  }
});

/** A copy of the solution with each `from` (found exactly once) replaced by its `to`. */
function broken(...edits: readonly (readonly [from: string, to: string])[]): string {
  let out = SOLUTION;
  for (const [from, to] of edits) {
    const at = out.indexOf(from);
    assert.ok(at >= 0 && out.indexOf(from, at + 1) < 0, `the solution has ${JSON.stringify(from)} once`);
    out = out.slice(0, at) + to + out.slice(at + from.length);
  }
  return out;
}

const CAST_BRANCH = `    if (e instanceof Cast && e.implicit && e.child instanceof Literal && e.child.type === "date" && e.type === "timestamp") {
      const days = e.child.value;
      return typeof days === "number" ? days * DAY_US : null;
    }
`;
const TO_DATE_BRANCH = `    if (isCall(e, "to_date")) {
      const [column] = e.args;
      // to_date(c) is a date: the day of c
      if (column instanceof ColumnRef && column.type === "timestamp") return { column, unit: "day", toUs: (v) => v * DAY_US };
    }
`;
const PARTS = "const parts = conjuncts(node.condition);";

/** One broken copy per check: the check it is about, what is wrong, the copy, and,
 * for one copy of each kind of failure, the message the check fails with. */
const BROKEN: readonly (readonly [check: string, what: string, source: string, message?: RegExp])[] = [
  ["pruning_ranges is registered", "runs before filter_pushdown", broken([`}, { before: "file_pruning" });`, `}, { before: "filter_pushdown" });`]),
    /^the rules run in the order pruning_ranges, filter_pushdown, file_pruning, join_reorder, projection_pushdown, topn: register pruning_ranges with \{ before: "file_pruning" \}/],
  ["date_trunc(unit, ts) = a timestamp", "a month is 30 days", broken(["Date.UTC(year, month + months, 1) * 1000]", "(Date.UTC(year, month, 1) + months * 30 * 86_400_000) * 1000]"]),
    /^select id from rides where date_trunc\('year', ts\) = timestamp '2023-01-01 00:00:00' order by id\n\(on kostka\)\n\d+ rows, expected \d+:\n {2}row /],
  ["date_trunc('day', ts) = a date", "does not see the literal in a Cast", broken([CAST_BRANCH, ""]),
    /^select id from rides where date_trunc\('day', ts\) = date '2024-01-15' order by id\nreads 8 of its 8 files \(1, 2, 3, 4, 5, 6, 7, 8\); expected 1 of its 8 files \(\d\): the files that can hold a ts in \[2024-01-15 00:00:00, 2024-01-16 00:00:00\)$/],
  ["to_date(ts) = a date", "leaves to_date alone", broken([TO_DATE_BRANCH, ""])],
  ["date_trunc of a date column", "reads a date as microseconds", broken([`unit: TIME_UNITS.includes(name) ? "day" : name, toUs: (v) => v * DAY_US }`, `unit: TIME_UNITS.includes(name) ? "day" : name, toUs: (v) => v }`]),
    /\nreads none of its 8 files; expected 1 of its 8 files \(\d\): the files that can hold a d in \[day 19758, day 19765\)$/],
  ["the range is added once", "skips every filter with more than one conjunct", broken([PARTS, `${PARTS}\n        if (parts.length > 1) return null;`])],
  ["LIKE 'prefix%'", "does not increase the prefix's last character", broken(["upper.push(String.fromCodePoint(last.codePointAt(0)! + 1));", "upper.push(last);"])],
  ["a pattern that starts with % or _", "ends the prefix only at %", broken([`ch === "%" || ch === "_"`, `ch === "%"`])],
  ["date_trunc compared with", "takes <= as <", broken([`case "<=": return [lt(next)];`, `case "<=": return [lt(aligned ? start : next)];`])],
  ["date_trunc(unit, ts) = a literal that is not", "gives = on such a literal the range of its unit", broken([`case "=": return aligned ? [ge(start), lt(next)] : [never(t.column)];`, `case "=": return [ge(us), lt(next)];`]),
    /\nreads 1 of its 8 files \(\d\); expected none of its 8 files: none, as the filter is true for no row$/],
  ["the literal on the left", "does not turn the comparison around", broken(["return truncRange(right, flipped, onLeft);", "return truncRange(right, e.name, onLeft);"])],
  ["NOT LIKE, <> and conjuncts inside OR", "looks for its conjuncts inside OR and NOT too", broken([PARTS, "const parts = (function all(e: Expr): Expr[] { return [e, ...e.children().flatMap(all)]; })(node.condition);"]),
    /^select id from words where w not like 'ab%' order by id\nreads \d of its 9 files \([\d, ]+\); expected 9 of its 9 files \(1, 2, 3, 4, 5, 6, 7, 8, 9\): every file, as the rule must add no range here$/],
  ["a comparison with null", "takes a null literal for no literal", broken(["    if (value === null) return [never(t.column)];\n", ""], ["    if (value === null) return [never(column)];\n", ""])],
];

/** The step (from 1) of the check whose name starts with `about`. */
function stepOfCheck(about: string): number {
  const at = T.steps.findIndex((s) => s.checks.some((c) => c.name.startsWith(about)));
  assert.ok(at >= 0, `a check is about "${about}"`);
  return at + 1;
}

describe("each check fails on a solution broken the way it is about, and only that check", () => {
  const all = T.steps.flatMap((s) => s.checks.map((c) => c.name));
  // the local tier runs the copy that skips a filter with several conjuncts (a check
  // of step 1, which runs alone); the full tier runs one for every check
  const copies = pick(BROKEN, [5]);

  for (const [about, what, source, message] of copies) {
    test(`${what}: fails "${about}…"`, async () => {
      const results = await runChecks(T, stepOfCheck(about), source, env());
      const target = results.filter((r) => r.check.startsWith(about));
      assert.equal(target.length, 1, `one check is about "${about}"`);
      const r = target[0]!;
      assert.ok(r.status === "failed", `${what} fails "${about}"`);
      if (message) assert.match(r.message, message);
      // the copy loads, and is wrong in that way only
      assert.deepEqual(failures(results.filter((x) => x !== r)), [], `${what}: every other check passes`);
      assert.deepEqual(allRules().map((r) => r.name), builtIns(), "uninstalled after");
    });
  }

  test("there is one broken copy per check", () => {
    assert.equal(BROKEN.length, all.length);
    assert.deepEqual(all.filter((c) => BROKEN.filter(([about]) => c.startsWith(about)).length !== 1), [], "each check has exactly one copy");
    assert.ok(copies.length >= 1);
    assert.equal(BROKEN.filter(([, , , message]) => message).length, 6, "six copies say what their message is");
  });
});

// full tier only: each of its queries runs the rule 100 times, which takes seconds
if (full) test("a rule with no fixpoint guard fails the fixpoint check with kostka's error, after loading", async () => {
  const source = broken(["          if (have.has(range.toString())) continue;\n", ""]);
  const results = await runChecks(T, 1, source, env());
  const r = (about: string) => results.find((x) => x.check.startsWith(about));
  assert.equal(r("pruning_ranges is registered")?.status, "passed", "the copy loads, and a query with nothing to add compiles");
  const fixpoint = r("the range is added once");
  assert.ok(fixpoint?.status === "failed", "the fixpoint check fails");
  assert.match(fixpoint.message, /^rule pruning_ranges \(extension pruning-ranges\) still reported changed after 100 passes: return changed: false when there is nothing left to do$/);
});

/** The files a plan's scan of `table` reads, and of how many. */
function filesOf(plan: PlanNode, table: string): [number, number] {
  const scans: Scan[] = [];
  const visit = (n: PlanNode) => (n instanceof Scan && n.table === table ? scans.push(n) : n.children().forEach(visit));
  visit(plan);
  assert.equal(scans.length, 1, `one scan of ${table}`);
  return [scans[0]!.info.files.length, scans[0]!.info.snapshotFiles.length];
}

describe("the checks' cases", () => {
  const ALL_CASES: readonly (readonly [string, readonly C.Case[]])[] = [
    ["units", C.UNIT_CASES], ["date literal", C.DATE_LITERAL_CASES], ["to_date", C.TO_DATE_CASES], ["date column", C.DATE_COLUMN_CASES],
    ["fixpoint", C.FIXPOINT_CASES], ["prefix", C.PREFIX_CASES], ["no prefix", C.NO_PREFIX_CASES], ["comparisons", C.COMPARISON_CASES],
    ["unaligned", C.UNALIGNED_CASES], ["literal left", C.LITERAL_LEFT_CASES], ["left alone", C.LEFT_ALONE_CASES], ["nulls", C.NULL_CASES],
  ];

  test("each keeps the files it says with the reference solution, and those are fewer than without it unless it keeps every file", async () => {
    const e = env();
    await loadTables(T.tables, e);
    assert.ok(e.db.files("rides").length >= 8 && e.db.files("words").length >= 8, "both tables are in several files");
    // a file of only nulls holds no value of any range: the cases reach that file
    assert.equal(e.db.files("words").at(-1)?.stats.get("w")?.min, null, "the last file of words holds only nulls");
    const without = (sql: string) => filesOf(e.db.compile(sql, { rules: builtIns() }).optimized, sql.includes(" rides ") ? "rides" : "words");
    // without the rule, every case reads every file, so the rule is what skips them
    // (FIXPOINT_CASES[1] writes the range itself)
    const extension = await installExtension(SOLUTION, "solution");
    try {
      let reached = 0;
      for (const [name, cases] of ALL_CASES) {
        for (const c of cases) {
          const sql = `select id from ${c.table} where ${c.where} order by id`;
          const [kept, of] = filesOf(e.db.compile(sql).optimized, c.table);
          const [keptWithout] = without(sql);
          if (c !== C.FIXPOINT_CASES[1]) assert.equal(keptWithout, of, `${name}: ${sql} reads every file without the rule`);
          if (c.keeps.kind === "all") assert.equal(kept, of, `${name}: ${sql}`);
          else if (c.keeps.kind === "none") assert.equal(kept, 0, `${name}: ${sql}`);
          else assert.ok(kept > 0 && kept < of, `${name}: ${sql} keeps some files, not all (${kept} of ${of})`);
          // the reference rows are not empty, except where no row can pass
          const want = referenceRows(e.reference, `select id from ${c.table} where ${c.sqlite} order by id`);
          assert.equal(want.length === 0, c.keeps.kind === "none", `${name}: ${c.sqlite} gives rows unless it keeps no file`);
          reached++;
        }
      }
      assert.equal(reached, ALL_CASES.reduce((k, [, cases]) => k + cases.length, 0));
    } finally {
      extension.uninstall();
    }
  });

  test("the words are in code point order, and the rides in time order", () => {
    const words = C.WORDS.filter((w): w is string => w !== null);
    assert.ok(words.includes(String.fromCodePoint(0x10ffff)) && words.length >= 20);
    assert.ok(words.every((w, i) => i === 0 || compareStrings(words[i - 1]!, w) < 0));
    assert.deepEqual(C.WORDS.slice(words.length), [null, null, null, null], "the nulls come last");
    const rides = T.tables.find((t) => t.name === "rides")!.rows.map((r) => r[1]).filter((v): v is number => typeof v === "number");
    assert.ok(rides.every((v, i) => i === 0 || v > rides[i - 1]!));
  });
});

/** A rule named pruning_ranges that adds `id < 0` to a filter on a scan (once): it
 * changes the rows, as no real rule may, so that the rows with it can agree with a
 * wrong SQLite clause while the rows without it do not. */
const DROPS_ROWS = `export default function install(kostka) {
  const { Filter, Scan, filter, rewritePlan } = kostka.plan;
  const { ColumnRef, and, call, conjuncts, literal } = kostka.expr;
  kostka.rules.register({ name: "pruning_ranges", doc: "drops every row", apply(plan) {
    return rewritePlan(plan, (node) => {
      if (!(node instanceof Filter) || !(node.child instanceof Scan) || conjuncts(node.condition).length > 1) return null;
      const id = node.child.schema.find((f) => f.name === "id");
      return filter(node.child, and(node.condition, call("<", [new ColumnRef(id.id, id.name, id.type), literal(0, "int")])));
    });
  } }, { before: "file_pruning" });
}`;

test("a case's rows without the rule are compared with SQLite too", async () => {
  const e = env();
  await loadTables(T.tables, e);
  const extension = await installExtension(DROPS_ROWS, "drops-rows");
  try {
    const ctx = { ...e, query: (sql: string) => e.db.query(sql) };
    // with the rule, no file and no row, as SQLite's wrong clause says; so the run
    // without the rule is the one that fails
    await assert.rejects(C.expectCases(ctx, [{ table: "rides", where: "id > 0", sqlite: "id < 0", keeps: { kind: "none" } }]), (err: Error) => {
      assert.match(err.message, /^select id from rides where id > 0 order by id\n\(on kostka, without pruning_ranges\)\n400 rows, expected 0:/);
      return true;
    });
  } finally {
    extension.uninstall();
  }
});

test("the example rule of step 1's instructions works: it adds IS NOT NULL once", async () => {
  const code = /```ts\n([\s\S]*?)```/.exec(T.steps[0]!.instructions)?.[1];
  assert.ok(code !== undefined && code.includes("not_null_equals"), "step 1 has the example");
  const e = env();
  await loadTables(T.tables, e);
  const extension = await installExtension(code, "example");
  try {
    const q = e.db.compile("select id from rides where id = 3");
    assert.deepEqual(q.timings.filter((t) => t.rule === "not_null_equals").map((t) => t.changed), [true, false]);
    assert.match(explain(q.optimized), /\(id#1 = 3\) AND \(id#1 IS NOT NULL\)/);
    assert.deepEqual(await q.start().run(), [[3]]);
  } finally {
    extension.uninstall();
  }
});

/** A Database with a few taxi trips (one on 2024-01-15, the rest on other days) and
 * zones, in the taxi tables' columns, a trip per file. */
async function fewTrips() {
  const db = openDatabase();
  db.fileRows = 1;
  for (const table of ["trips", "zones"]) {
    const columns = TAXI_SCHEMA[table];
    assert.ok(columns, `the taxi schema has ${table}`);
    await db.createTable(table, columns);
  }
  const us = (t: string) => Date.parse(`${t}Z`) * 1000;
  const trip = (pickup: string, zone: number, miles: number) => [us(pickup), us(pickup) + 1_200_000_000, 1, miles, zone, 2, "card", 10, 2, 0, 12];
  await db.append("trips", [
    trip("2024-01-03T08:00:00", 1, 3.1), trip("2024-01-15T09:10:00", 2, 20.4), trip("2024-01-15T18:00:00", 1, 1.5),
    trip("2024-01-23T07:00:00", 2, 4), trip("2024-01-29T23:50:00", 1, 2.2),
  ]);
  await db.append("zones", [[1, "Manhattan", "Upper East Side North", "Yellow Zone"], [2, "Queens", "JFK Airport", "Airports"]]);
  return db;
}

test("each step's example query runs over a few taxi trips with that step's solution, on both engines, with the rule's rewrite in its plan steps", async () => {
  const db = await fewTrips();
  const ran: number[] = [];
  for (const [i, step] of T.steps.entries()) {
    const extension = await installExtension(file(step.solution), `step ${i + 1}`);
    try {
      for (const engine of ["kostka", "spark"]) {
        const q = db.compile(step.example, { engine });
        assert.ok(q.trace.some((t) => t.rule === C.RULE), `step ${i + 1}'s example has a plan step of ${C.RULE} on ${engine}`);
        const [kept, of] = filesOf(q.optimized, "trips");
        assert.ok(kept < of, `step ${i + 1}'s example skips files of trips (${kept} of ${of})`);
        const rows = await q.start().run();
        assert.ok(rows.length >= 1, `step ${i + 1}'s example on ${engine} gave no rows`);
      }
      ran.push(i + 1);
    } finally {
      extension.uninstall();
    }
  }
  assert.deepEqual(ran, [1, 2, 3], "every step's example ran");
});

if (full) {
  test("on the NYC taxi trips, date_trunc('day', pickup_time) = date '2024-01-15' reads at most 2 of the 13 files with the rule, all without it, with the same rows", async () => {
    const db = openDatabase();
    const files = Object.fromEntries(Object.entries(TAXI_FILES).map(([t, p]) => [t, new Uint8Array(readFileSync(new URL(`../../docs/${p}`, import.meta.url)))]));
    await db.loadTaxi(files);
    const sql = "select pickup_time, distance from trips where date_trunc('day', pickup_time) = date '2024-01-15' order by pickup_time, distance";
    const plain = db.compile(sql, { rules: builtIns() });
    assert.deepEqual(filesOf(plain.optimized, "trips"), [13, 13]);
    const want = await plain.start().run();
    assert.ok(want.length > 1000, `the day has trips (${want.length})`);
    const extension = await installExtension(SOLUTION, "solution");
    try {
      const q = db.compile(sql);
      const [kept, of] = filesOf(q.optimized, "trips");
      assert.equal(of, 13);
      assert.ok(kept >= 1 && kept <= 2, `reads ${kept} of 13 files`);
      assert.deepEqual(await q.start().run(), want);
    } finally {
      extension.uninstall();
    }
  });
}

class MapStore implements KeyValueStore {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

test("the tutorial opens on the Learn tab at step 1 with no other tutorial passed", () => {
  const store = new MapStore();
  // timestamp_diff begun, with no step passed
  assert.ok(writeState(store, TIMESTAMP_DIFF, freshState("export default function install() {}")));
  assert.equal(readState(store, T), null, "nothing is kept of it yet");
  const state = freshState(file(T.starter));
  assert.equal(currentStep(state), 1);
  assert.equal(stepStatus(T, state.passed, 1), "open");
  assert.equal(stepStatus(T, state.passed, 2), "locked");
});
