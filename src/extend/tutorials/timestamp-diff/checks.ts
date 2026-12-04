// The checks of the timestamp_diff tutorial, step by step, and the tables they query.
// Fixed units (microsecond to week) are compared with SQLite, which holds a timestamp
// as its microseconds since 1970: `(end - start) / n` in integer division, which
// rounds toward zero, as timestamp_diff must. Calendar units (month, quarter, year)
// are compared with a table of expected values (CALENDAR_CASES), written here.

import { ExecutionError } from "../../../core/errors.ts";
import { lookupFunction } from "../../../core/functions/index.ts";
import { DAY_US, parseTimestamp, type Value } from "../../../core/types.ts";
import { CheckFailure, expectRows, referenceRows, type Check, type CheckContext, type CheckTable } from "../../checks.ts";

export const SIGNATURE = "timestamp_diff(unit string, start timestamp, end timestamp) → int";

/** Microseconds in each fixed unit, as SQLite divides by them. */
const FIXED_UNITS: readonly (readonly [string, number])[] = [
  ["microsecond", 1], ["millisecond", 1000], ["second", 1_000_000], ["minute", 60_000_000],
  ["hour", 3_600_000_000], ["day", DAY_US], ["week", 7 * DAY_US],
];
/** Every unit, in the order an unknown unit's error lists them. */
export const UNITS: readonly string[] = [...FIXED_UNITS.map(([u]) => u), "month", "quarter", "year"];

/** The microseconds of a timestamp written in the checks, which must be one. */
function us(text: string): number {
  const t = parseTimestamp(text);
  if (t === null) throw new Error(`the checks' timestamp '${text}' is not one`);
  return t;
}

/** Pairs of timestamps: ends after, at and before their starts, with parts of a unit
 * left over, so that rounding shows. */
const PAIRS: readonly (readonly [string, string])[] = [
  ["2024-01-01 00:00:00", "2024-01-01 00:00:59.999999"],
  ["2024-01-01 10:30:00", "2024-01-02 09:29:59"],
  ["2024-03-09 12:00:00", "2024-03-31 11:59:59"],
  ["2023-12-31 23:59:59", "2024-01-01 00:00:01"],
  ["2024-02-28 00:00:00", "2024-03-01 00:00:00"],
  ["2024-06-01 08:00:00", "2024-06-01 08:00:00"],
  ["2024-01-02 09:29:59", "2024-01-01 10:30:00"],
  ["2024-03-31 11:59:59", "2024-03-09 12:00:00"],
  ["2024-01-01 00:00:01.5", "2024-01-01 00:00:00"],
  ["2024-07-01 00:00:00", "2024-06-17 00:00:00.001"],
];

/** How many trips the trips table has, and in how many files. */
const TRIPS = 36;
const TRIP_FILES = 2;

/** Trips over two files, of a few minutes to a few hours, starting every 53 minutes
 * from 2024-01-01. */
function trips(): Value[][] {
  const start = us("2024-01-01 00:00:00");
  return Array.from({ length: TRIPS }, (_, i) => {
    const pickup = start + i * 53 * 60_000_000;
    const seconds = ((i * 2347) % 18_000) + 30;
    return [i + 1, pickup, pickup + seconds * 1_000_000];
  });
}

export const TABLES: readonly CheckTable[] = [
  { name: "one", columns: [["x", "int"]], rows: [[1]] },
  { name: "pairs", columns: [["id", "int"], ["s", "timestamp"], ["e", "timestamp"]], rows: PAIRS.map(([s, e], i) => [i + 1, us(s), us(e)]) },
  { name: "trips", columns: [["id", "int"], ["pickup", "timestamp"], ["dropoff", "timestamp"]], rows: trips(), fileRows: TRIPS / TRIP_FILES },
];

/** A case of a table of expected values: an expression, and what it must give. */
export type Case = readonly [expr: string, want: Value];

const diff = (unit: string, start: string, end: string) => `timestamp_diff('${unit}', timestamp '${start}', timestamp '${end}')`;

/** The tutorial's table of calendar units: month ends, a leap year, ends before their
 * starts, the same day of the month at an earlier time, quarters and years. */
export const CALENDAR_CASES: { readonly forward: readonly Case[]; readonly backward: readonly Case[]; readonly quartersAndYears: readonly Case[] } = {
  forward: [
    [diff("month", "2024-01-31 00:00:00", "2024-02-29 00:00:00"), 0],
    [diff("month", "2024-01-31 00:00:00", "2024-03-31 00:00:00"), 2],
    [diff("month", "2024-01-15 10:00:00", "2024-02-15 09:59:59"), 0],
    [diff("month", "2024-01-15 10:00:00", "2024-02-15 10:00:00"), 1],
    [diff("month", "2023-02-28 00:00:00", "2024-02-29 00:00:00"), 12],
    [diff("month", "2024-02-29 00:00:00", "2025-02-28 00:00:00"), 11],
    [diff("month", "2023-11-30 00:00:00", "2024-02-29 00:00:00"), 2],
    [diff("month", "2024-01-01 00:00:00", "2024-01-31 23:59:59"), 0],
  ],
  backward: [
    [diff("month", "2024-02-29 00:00:00", "2024-01-31 00:00:00"), 0],
    [diff("month", "2024-03-15 00:00:00", "2024-01-20 00:00:00"), -1],
    [diff("month", "2024-02-15 10:00:00", "2024-01-15 10:00:00"), -1],
    [diff("month", "2024-02-15 09:59:59", "2024-01-15 10:00:00"), 0],
    [diff("month", "2025-02-28 00:00:00", "2024-02-29 00:00:00"), -11],
  ],
  quartersAndYears: [
    [diff("quarter", "2024-01-01 00:00:00", "2024-12-31 00:00:00"), 3],
    [diff("quarter", "2024-03-31 00:00:00", "2024-04-01 00:00:00"), 0],
    [diff("quarter", "2024-01-15 00:00:00", "2024-04-15 00:00:00"), 1],
    [diff("quarter", "2024-12-31 00:00:00", "2024-01-01 00:00:00"), -3],
    [diff("year", "2023-12-31 00:00:00", "2024-01-01 00:00:00"), 0],
    [diff("year", "2024-02-29 00:00:00", "2025-02-28 00:00:00"), 0],
    [diff("year", "2024-02-29 00:00:00", "2028-02-29 00:00:00"), 4],
    [diff("year", "2024-05-31 00:00:00", "2020-06-01 00:00:00"), -3],
  ],
};

/** Each case's value from a query over `one`, against what it must give. */
async function expectCases(ctx: CheckContext, cases: readonly Case[]): Promise<void> {
  const got: Value[][] = [];
  for (const [expr] of cases) got.push([expr, await valueOf(ctx, expr)]);
  expectRows("each expression, then its value", got, cases.map(([expr, want]) => [expr, want]));
}

async function valueOf(ctx: CheckContext, expr: string, engine?: string): Promise<Value> {
  const { rows } = await ctx.query(`select ${expr} from one`, engine);
  return rows[0]?.[0] ?? null;
}

/** timestamp_diff over the pairs `where`, in every unit of `units`, against SQLite. */
async function expectFixed(ctx: CheckContext, units: readonly string[], where: string): Promise<void> {
  for (const [unit, n] of FIXED_UNITS.filter(([u]) => units.includes(u))) {
    const sql = `select id, timestamp_diff('${unit}', s, e) from pairs where ${where} order by id`;
    const want = referenceRows(ctx.reference, `select id, (e - s) / ${n} as diff from pairs where ${where} order by id`);
    expectRows(sql, (await ctx.query(sql)).rows, want);
  }
}

const registered: Check = {
  name: `timestamp_diff is registered as ${SIGNATURE}`,
  async run(ctx) {
    const fn = lookupFunction("timestamp_diff");
    if (!fn) throw new CheckFailure("there is no function timestamp_diff: register it with kostka.functions.register in install");
    if (fn.signature !== SIGNATURE) {
      throw new CheckFailure(`its signature is ${JSON.stringify(fn.signature ?? null)}, expected ${JSON.stringify(SIGNATURE)}`);
    }
    const sql = `select ${diff("second", "2024-01-01 00:00:00", "2024-01-01 00:00:10")} as d from one`;
    const { columns, rows } = await ctx.query(sql);
    if (columns[0]?.type !== "int") throw new CheckFailure(`${sql}\ngives a ${columns[0]?.type}, expected an int: make the overload return "int"`);
    expectRows(sql, rows, [[10]]);
  },
};

const fixedUnits: Check = {
  name: "seconds, minutes, hours, days and weeks between timestamps, as SQLite counts them",
  run: (ctx) => expectFixed(ctx, ["second", "minute", "hour", "day", "week"], "e >= s"),
};

const negative: Check = {
  name: "an end before the start counts down, rounded toward zero",
  run: (ctx) => expectFixed(ctx, FIXED_UNITS.map(([u]) => u), "e < s"),
};

const belowASecond: Check = {
  name: "milliseconds and microseconds",
  run: (ctx) => expectFixed(ctx, ["millisecond", "microsecond"], "true"),
};

const months: Check = {
  name: "months: one is complete only once the end reaches the start's day and time",
  run: (ctx) => expectCases(ctx, CALENDAR_CASES.forward),
};

const monthsBackward: Check = {
  name: "months when the end is before the start",
  run: (ctx) => expectCases(ctx, CALENDAR_CASES.backward),
};

const quartersAndYears: Check = {
  name: "quarters and years, rounded toward zero",
  run: (ctx) => expectCases(ctx, CALENDAR_CASES.quartersAndYears),
};

const nulls: Check = {
  name: "a null argument gives null",
  run: (ctx) => expectCases(ctx, [
    ["timestamp_diff(null, timestamp '2024-01-01 00:00:00', timestamp '2024-01-02 00:00:00')", null],
    ["timestamp_diff('hour', null, timestamp '2024-01-02 00:00:00')", null],
    ["timestamp_diff('month', timestamp '2024-01-01 00:00:00', null)", null],
    ["timestamp_diff('day', cast(null as timestamp), timestamp '2024-01-02 00:00:00')", null],
  ]),
};

const dates: Check = {
  name: "a date counts from its midnight",
  run: (ctx) => expectCases(ctx, [
    ["timestamp_diff('hour', date '2024-03-01', timestamp '2024-03-01 05:30:00')", 5],
    ["timestamp_diff('day', date '2024-02-28', date '2024-03-01')", 2],
    ["timestamp_diff('month', timestamp '2024-01-31 12:00:00', date '2024-02-29')", 0],
  ]),
};

const unknownUnit: Check = {
  name: "an unknown unit fails with an ExecutionError that lists the units",
  async run(ctx) {
    const expr = diff("fortnight", "2024-01-01 00:00:00", "2024-02-01 00:00:00");
    let value: Value;
    try {
      value = await valueOf(ctx, expr);
    } catch (e) {
      if (!(e instanceof ExecutionError)) throw e;
      // as whole words: "second" is inside "millisecond"
      const missing = UNITS.filter((u) => !new RegExp(`\\b${u}\\b`).test(e.message));
      if (missing.length) throw new CheckFailure(`${expr}\nfailed with "${e.message}", which does not name ${missing.join(", ")}`);
      return;
    }
    throw new CheckFailure(`${expr}\ngave ${JSON.stringify(value)}; expected an ExecutionError (kostka.errors.ExecutionError) that lists the units`);
  },
};

const anyCase: Check = {
  name: "the unit ignores case",
  run: (ctx) => expectCases(ctx, [
    [diff("Hour", "2024-01-01 00:00:00", "2024-01-01 05:00:00"), 5],
    [diff("MONTH", "2024-01-15 00:00:00", "2024-03-15 00:00:00"), 2],
    [diff("Week", "2024-01-01 00:00:00", "2024-01-15 00:00:00"), 2],
  ]),
};

/** The query of the trips check, and SQLite's version of it. */
export const TRIPS_SQL = "select timestamp_diff('hour', pickup, dropoff) as hours, count(*) as trips from trips group by hours order by hours";
const TRIPS_REFERENCE = "select (dropoff - pickup) / 3600000000 as hours, count(*) as trips from trips group by hours order by hours";

const tripsByHours: Check = {
  name: "trips grouped by their hours: the same rows as SQLite, on kostka and on the Spark-style engine",
  async run(ctx) {
    const want = referenceRows(ctx.reference, TRIPS_REFERENCE);
    for (const engine of ["kostka", "spark"]) expectRows(`${TRIPS_SQL} (on ${engine})`, (await ctx.query(TRIPS_SQL, engine)).rows, want);
  },
};

/** Each step's own checks. */
export const STEP_1_CHECKS: readonly Check[] = [registered, fixedUnits, negative, belowASecond];
export const STEP_2_CHECKS: readonly Check[] = [months, monthsBackward, quartersAndYears];
export const STEP_3_CHECKS: readonly Check[] = [nulls, dates, unknownUnit, anyCase, tripsByHours];
