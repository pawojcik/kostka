// The checks of the pruning_ranges tutorial, step by step, and the tables they query.
// Each check runs a list of cases: a WHERE clause on one of the tables, the same
// clause as SQLite writes it, and the files the scan must keep. A case runs on both
// engines, with the rule and without it (the query's rules but pruning_ranges); each
// run's rows must be SQLite's, and the plan with the rule must keep the case's files.
// A case names those files by a range on a column: the files whose min/max can hold a
// value in it, as file pruning judges them. Or none (the filter is true for no row),
// or all of them (the rule must add nothing).
//
// The tables are written in sorted order across small files, so that a range skips
// files: `rides` (timestamps a little over 7 hours apart, from 2023-12-20 to
// 2024-04-18, a few of them null, and their dates) and `words` (strings in code point
// order, some with U+10FFFF).

import { Scan, type PlanNode } from "../../../sql/plan.ts";
import { compareStrings, compareValues, DAY_US, formatTimestamp, parseTimestamp, type Value } from "../../../core/types.ts";
import { CheckFailure, expectRows, referenceRows, type Check, type CheckContext, type CheckTable } from "../../checks.ts";

/** The rule the reader writes. */
export const RULE = "pruning_ranges";
const ENGINES = ["kostka", "spark"];

/** The microseconds of a timestamp written in the checks, which must be one. */
function us(text: string): number {
  const t = parseTimestamp(text);
  if (t === null) throw new Error(`the checks' timestamp '${text}' is not one`);
  return t;
}
const days = (text: string) => us(`${text} 00:00:00`) / DAY_US;

const RIDES = 400;
const RIDE_FILE_ROWS = 50;
const FIRST_RIDE = us("2023-12-20 05:00:00");
/** 7 hours, 13 minutes and 137 ms, so that rides fall at every time of day. */
const RIDE_STEP_US = (7 * 3600 + 13 * 60) * 1_000_000 + 137_000;

/** Rides in time order; every 37th has no time. */
function rides(): Value[][] {
  return Array.from({ length: RIDES }, (_, i) => {
    const ts = i % 37 === 36 ? null : FIRST_RIDE + i * RIDE_STEP_US;
    return [i + 1, ts, ts === null ? null : Math.floor(ts / DAY_US)];
  });
}

const MAX = String.fromCodePoint(0x10ffff);
/** Words in code point order (as kostka compares strings), then nulls: 32 words and 4
 * nulls, in files of 4, so that the last file holds only nulls. */
export const WORDS: readonly (string | null)[] = [
  ...[
    "AB", "Ab", "_b", "a", "ab", "abc", "abcd", "abd", "abz", `ab${MAX}`, `ab${MAX}z`, "ac", "b", "ba", "bab", "bb",
    "bz", "c", `c${MAX}`, `c${MAX}${MAX}`, `c${MAX}${MAX}a`, "ca", "d", "x", "xa", "xy", "xyz", "z", "zz", MAX, `${MAX}a`,
    `${MAX}${MAX}`,
  ].sort(compareStrings),
  null, null, null, null,
];

export const TABLES: readonly CheckTable[] = [
  { name: "rides", columns: [["id", "int"], ["ts", "timestamp"], ["d", "date"]], rows: rides(), fileRows: RIDE_FILE_ROWS },
  { name: "words", columns: [["id", "int"], ["w", "string"]], rows: WORDS.map((w, i) => [i + 1, w]), fileRows: 4 },
];

/** The files a case's scan must keep, with the rule. */
export type Keeps =
  /** The files whose `column` can hold a value from `lo` (inclusive) to `hi`
   * (exclusive); null leaves that end open. */
  | { readonly kind: "range"; readonly column: string; readonly lo: Value; readonly hi: Value }
  /** No file: the filter is true for no row. */
  | { readonly kind: "none" }
  /** Every file: the rule must add no range. */
  | { readonly kind: "all" };

/** A query of a check: `select id from <table> where <where> order by id`, and the
 * WHERE clause SQLite gets instead. */
export interface Case {
  readonly table: "rides" | "words";
  readonly where: string;
  readonly sqlite: string;
  readonly keeps: Keeps;
}

const range = (column: string, lo: Value, hi: Value): Keeps => ({ kind: "range", column, lo, hi });
const NONE: Keeps = { kind: "none" };
const ALL: Keeps = { kind: "all" };
const ride = (where: string, sqlite: string, keeps: Keeps): Case => ({ table: "rides", where, sqlite, keeps });
const word = (where: string, sqlite: string, keeps: Keeps): Case => ({ table: "words", where, sqlite, keeps });

/** SQLite's day, and its parts of a timestamp, of the column ts (microseconds). */
const DAY = "date(ts / 1000000, 'unixepoch')";
const MONTH = "strftime('%Y-%m', ts / 1000000, 'unixepoch')";
const WEEK = "date(ts / 1000000, 'unixepoch', 'weekday 0', '-6 days')";
/** ts in [from, to), timestamps written in the checks. */
const tsIn = (from: string, to: string | null) => range("ts", us(from), to === null ? null : us(to));
const tsBelow = (to: string) => range("ts", null, us(to));

/** Step 1: date_trunc(unit, ts) = a timestamp, in every unit. */
export const UNIT_CASES: readonly Case[] = [
  ride("date_trunc('day', ts) = timestamp '2024-01-15 00:00:00'", `${DAY} = '2024-01-15'`, tsIn("2024-01-15 00:00:00", "2024-01-16 00:00:00")),
  ride("date_trunc('year', ts) = timestamp '2023-01-01 00:00:00'", "strftime('%Y', ts / 1000000, 'unixepoch') = '2023'", tsIn("2023-01-01 00:00:00", "2024-01-01 00:00:00")),
  ride("date_trunc('quarter', ts) = timestamp '2024-04-01 00:00:00'", `${MONTH} between '2024-04' and '2024-06'`, tsIn("2024-04-01 00:00:00", "2024-07-01 00:00:00")),
  ride("date_trunc('Month', ts) = timestamp '2024-01-01 00:00:00'", `${MONTH} = '2024-01'`, tsIn("2024-01-01 00:00:00", "2024-02-01 00:00:00")),
  ride("date_trunc('week', ts) = timestamp '2024-02-05 00:00:00'", `${WEEK} = '2024-02-05'`, tsIn("2024-02-05 00:00:00", "2024-02-12 00:00:00")),
  ride("date_trunc('hour', ts) = timestamp '2024-01-19 06:00:00'", "strftime('%Y-%m-%d %H', ts / 1000000, 'unixepoch') = '2024-01-19 06'", tsIn("2024-01-19 06:00:00", "2024-01-19 07:00:00")),
  ride("date_trunc('second', ts) = timestamp '2024-01-19 06:40:13'", "strftime('%Y-%m-%d %H:%M:%S', ts / 1000000, 'unixepoch') = '2024-01-19 06:40:13'", tsIn("2024-01-19 06:40:13", "2024-01-19 06:40:14")),
];

/** Step 1: a date compared with date_trunc of a timestamp, which kostka casts. */
export const DATE_LITERAL_CASES: readonly Case[] = [
  ride("date_trunc('day', ts) = date '2024-01-15'", `${DAY} = '2024-01-15'`, tsIn("2024-01-15 00:00:00", "2024-01-16 00:00:00")),
];

export const TO_DATE_CASES: readonly Case[] = [
  ride("to_date(ts) = date '2024-01-15'", `${DAY} = '2024-01-15'`, tsIn("2024-01-15 00:00:00", "2024-01-16 00:00:00")),
];

/** Step 1: date_trunc of a date column: its range is in days. */
export const DATE_COLUMN_CASES: readonly Case[] = [
  ride("date_trunc('week', d) = date '2024-02-05'", "date(d * 86400, 'unixepoch', 'weekday 0', '-6 days') = '2024-02-05'", range("d", days("2024-02-05"), days("2024-02-12"))),
  ride("date_trunc('hour', d) = date '2024-03-10'", `d = ${days("2024-03-10")}`, range("d", days("2024-03-10"), days("2024-03-11"))),
];

/** Step 1: a filter with another conjunct, and one that has the range already. */
const ADDS = "date_trunc('day', ts) = timestamp '2024-01-15 00:00:00' and id > 0";
const HAS = "date_trunc('day', ts) = timestamp '2024-01-15 00:00:00' and ts >= timestamp '2024-01-15 00:00:00' and ts < timestamp '2024-01-16 00:00:00'";
export const FIXPOINT_CASES: readonly Case[] = [
  ride(ADDS, `${DAY} = '2024-01-15' and id > 0`, tsIn("2024-01-15 00:00:00", "2024-01-16 00:00:00")),
  ride(HAS, `${DAY} = '2024-01-15'`, tsIn("2024-01-15 00:00:00", "2024-01-16 00:00:00")),
];

/** Step 2: LIKE with a prefix: from the prefix to the prefix with its last code point
 * increased (U+10FFFF dropped first, as it can't be). */
export const PREFIX_CASES: readonly Case[] = [
  word("w like 'ab%'", "w glob 'ab*'", range("w", "ab", "ac")),
  word("w like 'abc'", "w glob 'abc'", range("w", "abc", "abd")),
  word(`w like 'ab${MAX}%'`, `w glob 'ab${MAX}*'`, range("w", `ab${MAX}`, "ac")),
  word(`w like 'c${MAX}${MAX}%'`, `w glob 'c${MAX}${MAX}*'`, range("w", `c${MAX}${MAX}`, "d")),
  word(`w like '${MAX}%'`, `w glob '${MAX}*'`, range("w", MAX, null)),
];

/** Step 2: patterns whose prefix is empty. */
export const NO_PREFIX_CASES: readonly Case[] = [
  word("w like '%b'", "w glob '*b'", ALL),
  word("w like '_b%'", "w glob '?b*'", ALL),
];

/** Step 3: the other comparisons, with literals at the start of a unit and not. */
export const COMPARISON_CASES: readonly Case[] = [
  ride("date_trunc('month', ts) < date '2024-02-01'", `${MONTH} < '2024-02'`, tsBelow("2024-02-01 00:00:00")),
  ride("date_trunc('month', ts) < timestamp '2024-02-10 00:00:00'", `${MONTH} <= '2024-02'`, tsBelow("2024-03-01 00:00:00")),
  ride("date_trunc('day', ts) <= timestamp '2024-01-15 00:00:00'", `${DAY} <= '2024-01-15'`, tsBelow("2024-01-16 00:00:00")),
  ride("date_trunc('day', ts) > timestamp '2024-03-01 00:00:00'", `${DAY} > '2024-03-01'`, tsIn("2024-03-02 00:00:00", null)),
  ride("date_trunc('week', ts) >= timestamp '2024-02-07 00:00:00'", `${WEEK} >= '2024-02-07'`, tsIn("2024-02-12 00:00:00", null)),
  ride("date_trunc('day', ts) >= date '2024-03-10'", `${DAY} >= '2024-03-10'`, tsIn("2024-03-10 00:00:00", null)),
];

/** Step 3: `=` with a literal that is not the start of a unit holds for no row. */
export const UNALIGNED_CASES: readonly Case[] = [
  ride("date_trunc('day', ts) = timestamp '2024-01-15 12:00:00'", `${DAY} = '2024-01-15 12:00:00'`, NONE),
  ride("date_trunc('month', ts) = date '2024-01-15'", "date(ts / 1000000, 'unixepoch', 'start of month') = '2024-01-15'", NONE),
];

export const LITERAL_LEFT_CASES: readonly Case[] = [
  ride("date '2024-01-15' = date_trunc('day', ts)", `'2024-01-15' = ${DAY}`, tsIn("2024-01-15 00:00:00", "2024-01-16 00:00:00")),
  ride("timestamp '2024-02-01 00:00:00' <= date_trunc('month', ts)", `'2024-02' <= ${MONTH}`, tsIn("2024-02-01 00:00:00", null)),
];

/** Step 3: conjuncts the rule must leave alone: a range would drop rows they keep. */
export const LEFT_ALONE_CASES: readonly Case[] = [
  word("w not like 'ab%'", "w not glob 'ab*'", ALL),
  ride("date_trunc('day', ts) = timestamp '2024-01-15 00:00:00' or id = 3", `${DAY} = '2024-01-15' or id = 3`, ALL),
  ride("date_trunc('day', ts) <> timestamp '2024-01-15 00:00:00'", `${DAY} <> '2024-01-15'`, ALL),
];

/** Step 3: a comparison with null is true for no row. */
export const NULL_CASES: readonly Case[] = [
  ride("date_trunc('day', ts) = null", "ts = null", NONE),
  word("w like null", "w glob null", NONE),
];

/** Runs each case: its rows with the rule and without it, on both engines, against
 * SQLite, and the files its scan keeps with the rule. */
export async function expectCases(ctx: CheckContext, cases: readonly Case[]): Promise<void> {
  const without = rulesWithout(ctx);
  for (const c of cases) {
    const sql = `select id from ${c.table} where ${c.where} order by id`;
    const want = referenceRows(ctx.reference, `select id from ${c.table} where ${c.sqlite} order by id`);
    for (const engine of ENGINES) {
      const q = ctx.db.compile(sql, { engine });
      expectFiles(sql, q.optimized, c);
      expectRows(`${sql}\n(on ${engine})`, await q.start().run(), want);
      const plain = ctx.db.compile(sql, { engine, rules: without });
      expectRows(`${sql}\n(on ${engine}, without ${RULE})`, await plain.start().run(), want);
    }
  }
}

/** The names of the rules a query runs, but pruning_ranges. */
function rulesWithout(ctx: CheckContext): string[] {
  const names = ctx.db.compile("select id from rides").timings.map((t) => t.rule);
  return [...new Set(names)].filter((name) => name !== RULE);
}

/** Throws a CheckFailure when the scan of the case's table in `plan` does not keep
 * the case's files. */
function expectFiles(sql: string, plan: PlanNode, c: Case): void {
  const scan = scanOf(plan, c.table);
  if (scan === null) throw new CheckFailure(`${sql}\nhas no scan of ${c.table} in its plan`);
  const all = scan.info.snapshotFiles;
  const got = scan.info.files.map((f) => all.indexOf(f));
  const want = all.flatMap((f, i) => (keeps(c.keeps, f.stats.get(columnOf(c.keeps)) ?? null) ? [i] : []));
  if (got.join() === want.join()) return;
  throw new CheckFailure(`${sql}\nreads ${showFiles(got, all.length)}; expected ${showFiles(want, all.length)}: ${whatKeeps(c.keeps)}`);
}

function scanOf(plan: PlanNode, table: string): Scan | null {
  if (plan instanceof Scan) return plan.table === table ? plan : null;
  for (const child of plan.children()) {
    const scan = scanOf(child, table);
    if (scan) return scan;
  }
  return null;
}

const columnOf = (k: Keeps) => (k.kind === "range" ? k.column : "");

/** Whether a file with the column statistics `stats` holds a value in the range. */
function keeps(k: Keeps, stats: { readonly min: Value; readonly max: Value } | null): boolean {
  switch (k.kind) {
    case "all": return true;
    case "none": return false;
    case "range":
      // a file of only nulls holds no value in any range
      if (stats === null || stats.min === null || stats.max === null) return false;
      return (k.lo === null || compareValues(stats.max, k.lo) >= 0) && (k.hi === null || compareValues(stats.min, k.hi) < 0);
    default: {
      const never: never = k;
      throw new Error(`unknown files to keep: ${JSON.stringify(never)}`);
    }
  }
}

function showFiles(files: readonly number[], of: number): string {
  if (!files.length) return `none of its ${of} files`;
  return `${files.length} of its ${of} files (${files.map((i) => i + 1).join(", ")})`;
}

function whatKeeps(k: Keeps): string {
  switch (k.kind) {
    case "all": return "every file, as the rule must add no range here";
    case "none": return "none, as the filter is true for no row";
    case "range": {
      const show = (v: Value) => (v === null ? "" : k.column === "ts" ? formatTimestamp(v as number) : k.column === "d" ? `day ${v}` : JSON.stringify(v));
      return `the files that can hold a ${k.column} in [${show(k.lo)}, ${show(k.hi)})`;
    }
    default: {
      const never: never = k;
      throw new Error(`unknown files to keep: ${JSON.stringify(never)}`);
    }
  }
}

/** The rules' first passes, in the order they ran. */
const ruleOrder = (ctx: CheckContext, sql: string) => [...new Set(ctx.db.compile(sql).timings.map((t) => t.rule))];

const registered: Check = {
  name: `${RULE} is registered, and runs after filter_pushdown, just before file_pruning`,
  async run(ctx) {
    const order = ruleOrder(ctx, "select id from rides where id = 1");
    const at = order.indexOf(RULE);
    if (at < 0) throw new CheckFailure(`there is no rule ${RULE} (the rules are ${order.join(", ")}): register it with kostka.rules.register in install`);
    if (order[at - 1] !== "filter_pushdown" || order[at + 1] !== "file_pruning") {
      throw new CheckFailure(`the rules run in the order ${order.join(", ")}: register ${RULE} with { before: "file_pruning" }, so that it runs once filter_pushdown has put the filters on the scans, and before file_pruning reads them`);
    }
  },
};

const units: Check = {
  name: "date_trunc(unit, ts) = a timestamp reads only the files of that unit, in every unit",
  run: (ctx) => expectCases(ctx, UNIT_CASES),
};

const dateLiteral: Check = {
  name: "date_trunc('day', ts) = a date, which kostka casts to a timestamp",
  run: (ctx) => expectCases(ctx, DATE_LITERAL_CASES),
};

const toDate: Check = {
  name: "to_date(ts) = a date reads only the files of that day",
  run: (ctx) => expectCases(ctx, TO_DATE_CASES),
};

const dateColumn: Check = {
  name: "date_trunc of a date column: the range is in days",
  run: (ctx) => expectCases(ctx, DATE_COLUMN_CASES),
};

/** The passes pruning_ranges takes on `sql` (whether each changed the plan), against
 * what they must be. */
function expectPasses(ctx: CheckContext, sql: string, want: readonly boolean[], why: string): void {
  const got = ctx.db.compile(sql).timings.filter((t) => t.rule === RULE).map((t) => t.changed);
  if (got.join() === want.join()) return;
  throw new CheckFailure(`${sql}\n${RULE} took ${got.length} passes (changed: ${got.join(", ")}); expected ${want.length} (changed: ${want.join(", ")}): ${why}`);
}

const fixpoint: Check = {
  name: "the range is added once: the rule's next pass changes nothing, and a filter that has the range is left as it is",
  async run(ctx) {
    await expectCases(ctx, FIXPOINT_CASES);
    expectPasses(ctx, `select id from rides where ${ADDS}`, [true, false], "the first adds the range, the second finds it there and returns changed: false");
    expectPasses(ctx, `select id from rides where ${HAS}`, [false], "the filter has the range already, so there is nothing to add");
  },
};

const prefixes: Check = {
  name: "LIKE 'prefix%' reads only the files of words from the prefix to the prefix with its last character increased",
  run: (ctx) => expectCases(ctx, PREFIX_CASES),
};

const noPrefix: Check = {
  name: "a pattern that starts with % or _ adds nothing",
  run: (ctx) => expectCases(ctx, NO_PREFIX_CASES),
};

const comparisons: Check = {
  name: "date_trunc compared with <, <=, > and >=, with a literal at the start of a unit and not",
  run: (ctx) => expectCases(ctx, COMPARISON_CASES),
};

const unaligned: Check = {
  name: "date_trunc(unit, ts) = a literal that is not the start of a unit reads no file",
  run: (ctx) => expectCases(ctx, UNALIGNED_CASES),
};

const literalLeft: Check = {
  name: "the literal on the left: date '…' = date_trunc(…)",
  run: (ctx) => expectCases(ctx, LITERAL_LEFT_CASES),
};

const leftAlone: Check = {
  name: "NOT LIKE, <> and conjuncts inside OR are left alone",
  run: (ctx) => expectCases(ctx, LEFT_ALONE_CASES),
};

const nulls: Check = {
  name: "a comparison with null reads no file",
  run: (ctx) => expectCases(ctx, NULL_CASES),
};

/** Each step's own checks. */
export const STEP_1_CHECKS: readonly Check[] = [registered, units, dateLiteral, toDate, dateColumn, fixpoint];
export const STEP_2_CHECKS: readonly Check[] = [prefixes, noPrefix];
export const STEP_3_CHECKS: readonly Check[] = [comparisons, unaligned, literalLeft, leftAlone, nulls];
