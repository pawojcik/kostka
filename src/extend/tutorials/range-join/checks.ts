// The checks of the range_join tutorial, step by step, the tables they query, and the
// table the examples query (SLOTS). A check runs joins on kostka's engine: each one's
// rows must be SQLite's (in any order), and its operators must show whether the
// strategy was used (IndexedProbe(range_join, …)) or the nested loop was
// (HashProbe(…, 0 key(s))). Two checks of step 2 also count the candidates the probes
// gave: no more than the pairs that match, as the index of the instructions gives
// only the rows whose lo and hi hold. The last one compares the simulated time with
// the nested loop's (the setting indexedJoins off), under the cost model.
//
// The tables: `events` (400 times from 0 to 999, a few null), `bands` (100 intervals
// that overlap, a few with a null bound), `spans` (100 intervals 6 wide, 4 apart, so
// that times fall on both bounds) and `bunched` (intervals that all hold every time
// from 0 to 20, and a few with a null bound). Every join puts events on the probe
// side: inner joins of all of them (join_reorder makes the smaller side the build
// side), and left joins (which keep their sides) where events are filtered.

import type { QueryOptions } from "../../../api/query.ts";
import { formatTimestamp, parseTimestamp, type Value } from "../../../core/types.ts";
import { CheckFailure, referenceRows, type Check, type CheckContext, type CheckTable } from "../../checks.ts";

/** The strategy the reader writes. */
export const STRATEGY = "range_join";
const NESTED_LOOP = /^HashProbe\((inner|left), 0 key\(s\)\)$/;

const EVENTS = 400;
/** Event i (from 0) is at (13 × i) mod 1000: every time once, every last digit often;
 * every 41st has no time. */
const eventTime = (i: number): number | null => ((i + 1) % 41 === 0 ? null : (i * 13) % 1000);

/** Band i: from (37 × i) mod 960, 5 to 40 wide, so that bands overlap; a few have no
 * lo or no hi. */
function band(i: number): Value[] {
  const lo = (i * 37) % 960;
  return [i + 1, i % 23 === 11 ? null : lo, i % 29 === 13 ? null : lo + 5 + (i % 8) * 5];
}

/** Bunched: 40 intervals from -10 to 0 up to 21 to 30, so that each holds every time
 * from 0 to 20, then 4 with a null bound. */
const BUNCHED: readonly (readonly Value[])[] = [
  ...Array.from({ length: 40 }, (_, i) => [-(i % 11), 21 + ((i * 7) % 10)]),
  [null, 15], [5, null], [null, null], [null, 18],
].map((r, i) => [i + 1, ...r]);

export const TABLES: readonly CheckTable[] = [
  { name: "events", columns: [["id", "int"], ["t", "int"]], rows: Array.from({ length: EVENTS }, (_, i) => [i + 1, eventTime(i)]), fileRows: 100 },
  { name: "bands", columns: [["id", "int"], ["lo", "int"], ["hi", "int"]], rows: Array.from({ length: 100 }, (_, i) => band(i)), fileRows: 50 },
  { name: "spans", columns: [["id", "int"], ["lo", "int"], ["hi", "int"]], rows: Array.from({ length: 100 }, (_, i) => [i + 1, 10 * i, 10 * i + 6]) },
  { name: "bunched", columns: [["id", "int"], ["lo", "int"], ["hi", "int"]], rows: BUNCHED },
];

/** The microseconds of a timestamp written here, which must be one. */
function us(text: string): number {
  const t = parseTimestamp(text);
  if (t === null) throw new Error(`the checks' timestamp '${text}' is not one`);
  return t;
}

const SLOT_US = 15 * 60_000_000;
const JANUARY_US = us("2024-01-01 00:00:00");
/** The 15-minute slots of January 2024, which the examples join with the taxi trips:
 * a start, a stop (the next slot's start) and a label ("2024-01-15 08:45"). */
export const SLOTS: CheckTable = {
  name: "slots",
  columns: [["start", "timestamp"], ["stop", "timestamp"], ["label", "string"]],
  rows: Array.from({ length: 31 * 24 * 4 }, (_, i) => {
    const start = JANUARY_US + i * SLOT_US;
    return [start, start + SLOT_US, formatTimestamp(start).slice(0, 16)];
  }),
};

/** What a run of a join shows: its rows, its operators' labels, the candidates its
 * IndexedProbes gave, and its simulated time. */
interface Run {
  readonly rows: readonly (readonly Value[])[];
  readonly labels: readonly string[];
  readonly candidates: number;
  readonly elapsedNs: number;
}

/** Runs `sql` on kostka's engine, with `o`. */
async function run(ctx: CheckContext, sql: string, o: QueryOptions = {}): Promise<Run> {
  const e = ctx.db.compile(sql, { ...o, engine: "kostka" }).start();
  const rows = await e.run();
  const ops = operators(e.state());
  const candidates = ops.filter((op) => op.label.startsWith("IndexedProbe(")).reduce((n, op) => n + op.candidates, 0);
  return { rows, labels: ops.map((op) => op.label), candidates, elapsedNs: e.elapsedNs };
}

/** The operators in kostka's state, read with care: the state is plain data. */
function operators(state: unknown): { label: string; candidates: number }[] {
  const pipelines = isObject(state) ? state["pipelines"] : undefined;
  if (!Array.isArray(pipelines)) throw new Error("kostka's state has no pipelines");
  return pipelines.flatMap((p: unknown) => {
    const ops = isObject(p) ? p["ops"] : undefined;
    if (!Array.isArray(ops)) throw new Error("a pipeline in kostka's state has no operators");
    return ops.map((op: unknown) => {
      const label = isObject(op) ? op["label"] : undefined;
      if (typeof label !== "string") throw new Error("an operator in kostka's state has no label");
      const s = isObject(op) ? op["state"] : undefined;
      const candidates = isObject(s) ? s["candidates"] : undefined;
      return { label, candidates: typeof candidates === "number" ? candidates : 0 };
    });
  });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Rows in a fixed order (nulls first), so that two runs compare in any order. */
function sorted(rows: readonly (readonly Value[])[]): (readonly Value[])[] {
  const cmp = (a: Value, b: Value) => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1);
  return [...rows].sort((a, b) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const c = cmp(a[i] ?? null, b[i] ?? null);
      if (c) return c;
    }
    return 0;
  });
}

/** Throws a CheckFailure when the rows of `got` are not SQLite's for `sql`. */
function expectSqliteRows(ctx: CheckContext, sql: string, got: Run): void {
  const want = sorted(referenceRows(ctx.reference, sql));
  const have = sorted(got.rows);
  const show = (r: readonly Value[]) => `(${r.map((v) => JSON.stringify(v)).join(", ")})`;
  const key = (r: readonly Value[]) => show(r);
  const left = new Map<string, number>();
  for (const r of want) left.set(key(r), (left.get(key(r)) ?? 0) + 1);
  const extra: string[] = [];
  for (const r of have) {
    const n = left.get(key(r)) ?? 0;
    if (n) left.set(key(r), n - 1);
    else extra.push(show(r));
  }
  const missing = [...left].flatMap(([k, n]) => Array.from({ length: n }, () => k));
  if (!extra.length && !missing.length) return;
  const some = (xs: string[]) => xs.slice(0, 5).join(", ") + (xs.length > 5 ? `, … (${xs.length} in all)` : "");
  throw new CheckFailure(`${sql}\ngave ${have.length} rows, expected ${want.length}${missing.length ? `\n  missing: ${some(missing)}` : ""}${extra.length ? `\n  not expected: ${some(extra)}` : ""}`);
}

/** Throws a CheckFailure unless `got` ran the join with range_join (`indexed`) or as
 * a nested loop. */
function expectJoin(sql: string, got: Run, indexed: boolean, why: string): void {
  const strategy = got.labels.filter((l) => l.startsWith(`IndexedProbe(${STRATEGY},`));
  const loops = got.labels.filter((l) => NESTED_LOOP.test(l));
  const ok = indexed ? strategy.length === 1 && loops.length === 0 : strategy.length === 0 && loops.length === 1;
  if (ok) return;
  const want = indexed ? `IndexedProbe(${STRATEGY}, …)` : "the nested loop, HashProbe(…, 0 key(s))";
  throw new CheckFailure(`${sql}\nran as ${got.labels.join(" → ")}; expected ${want}: ${why}`);
}

/** Runs each join on kostka: SQLite's rows, run as `indexed` says. */
async function expectJoins(ctx: CheckContext, sqls: readonly string[], indexed: boolean, why: string, o: QueryOptions = {}): Promise<void> {
  for (const sql of sqls) {
    const got = await run(ctx, sql, o);
    expectJoin(sql, got, indexed, why);
    expectSqliteRows(ctx, sql, got);
  }
}

const SELECT_BANDS = "select e.id eid, e.t, s.id sid from events e";

/** Step 1: x on the right of both comparisons. */
export const RIGHT_SIDE: readonly string[] = [
  `${SELECT_BANDS} join bands s on s.lo < e.t and s.hi > e.t`,
];

/** Step 1: x on the left, with each comparison, and BETWEEN. */
export const LEFT_SIDE: readonly string[] = [
  `${SELECT_BANDS} join bands s on e.t >= s.lo and e.t < s.hi`,
  `${SELECT_BANDS} join bands s on e.t > s.lo and e.t <= s.hi`,
  `${SELECT_BANDS} join bands s on e.t between s.lo and s.hi`,
];

/** Step 1: other conjuncts beside the range, and a left join. */
export const OTHER_CONJUNCTS: readonly string[] = [
  `${SELECT_BANDS} join bands s on e.t > s.lo and s.id % 2 = 1 and e.t < s.hi`,
  `${SELECT_BANDS} left join bands s on e.t > s.lo and e.t < s.hi and s.id % 3 <> 0`,
];

/** Step 1: conditions with no range: one bound, a bound from the probe side, and
 * bounds on two different columns of the probe side. They join the bunched
 * intervals, whose hi is at most 30, so few events fall below it: with the bands,
 * these joins give thousands of rows each, and the check took seconds. */
export const NO_RANGE: readonly string[] = [
  `${SELECT_BANDS} join bunched s on e.t < s.hi`,
  `${SELECT_BANDS} join bunched s on e.t >= s.lo and e.t < e.id`,
  `${SELECT_BANDS} join bunched s on s.lo <= e.t and e.id < s.hi`,
];

/** Step 2: overlapping bands, a few with a null bound, inner and left. */
export const OVERLAPS: readonly string[] = [
  `${SELECT_BANDS} join bands s on s.lo <= e.t and e.t < s.hi`,
  `${SELECT_BANDS} left join bands s on s.lo <= e.t and e.t < s.hi`,
];

const SELECT_SPANS = "select e.id eid, e.t, s.id sid from events e join spans s on";
/** Step 2: times on both bounds, each bound inclusive or exclusive. */
export const BOUNDS: readonly string[] = [
  `${SELECT_SPANS} s.lo <= e.t and e.t < s.hi`,
  `${SELECT_SPANS} s.lo < e.t and e.t <= s.hi`,
  `${SELECT_SPANS} e.t between s.lo and s.hi`,
];

/** Step 2: the join whose candidates and time are counted. */
export const FAST = `${SELECT_SPANS} s.lo <= e.t and e.t < s.hi`;

/** Step 2: the times up to 20, which every bunched interval with no null bound holds,
 * so that only a row with a null bound can be a candidate too many. */
export const NULL_BOUNDS = "select e.id eid, e.t, b.id bid from events e left join bunched b on b.lo <= e.t and e.t < b.hi where e.t <= 20";

/** Step 3: one probe row, which the nested loop handles faster than a sort. */
export const FEW = `${SELECT_BANDS} left join bands s on s.lo <= e.t and e.t < s.hi where e.id = 7`;
/** Step 3: the same, with a condition that costs the nested loop three times as much
 * per pair. */
export const COSTLY = `${SELECT_BANDS} left join bands s on s.lo <= e.t and e.t < s.hi and s.id + e.id > 0 and s.id * 2 <> e.id where e.id = 7`;

/** The pairs of FAST and NULL_BOUNDS that match: as many candidates as the index of
 * step 2 gives, since its probe gives only the rows whose lo and hi hold. */
export const FAST_MATCHES = "select count(*) n from events e join spans s on s.lo <= e.t and e.t < s.hi";
export const NULL_BOUNDS_MATCHES = "select count(*) n from events e join bunched b on b.lo <= e.t and e.t < b.hi where e.t <= 20";

/** Throws a CheckFailure when `got` gave more candidates than the pairs that match,
 * which SQLite counts with `countSql`. */
function expectCandidates(ctx: CheckContext, sql: string, got: Run, countSql: string, why: string): void {
  const matches = Number(referenceRows(ctx.reference, countSql)[0]?.[0]);
  if (got.candidates <= matches) return;
  throw new CheckFailure(`${sql}\nprobe gave ${got.candidates} candidates for ${matches} pairs that match: ${why}`);
}

const USE_INDEX = "the condition has lo <= x and x < hi, so plan returns a plan";

const rightSide: Check = {
  name: "x on the right of the comparisons: s.lo < e.t and s.hi > e.t",
  run: (ctx) => expectJoins(ctx, RIGHT_SIDE, true, `${USE_INDEX}: turn a comparison around when the probe side's column is on its right`),
};

const leftSide: Check = {
  name: "x on the left, with >=, >, <, <= and BETWEEN",
  run: (ctx) => expectJoins(ctx, LEFT_SIDE, true, `${USE_INDEX}, with each bound inclusive (>=, <=) or not (>, <); BETWEEN arrives as >= and <=`),
};

const otherConjuncts: Check = {
  name: "other conjuncts beside the range, and a left join",
  run: (ctx) => expectJoins(ctx, OTHER_CONJUNCTS, true, `${USE_INDEX}; other conjuncts may sit beside the range, as kostka checks the whole condition on each candidate`),
};

const noRange: Check = {
  name: "a condition with no range is left to the nested loop",
  run: (ctx) => expectJoins(ctx, NO_RANGE, false, "the condition has no lower and upper bound from the build side on one column of the probe side, so plan returns null"),
};

const overlaps: Check = {
  name: "overlapping intervals, and intervals with a null bound, in inner and left joins",
  run: (ctx) => expectJoins(ctx, OVERLAPS, true, USE_INDEX),
};

const bounds: Check = {
  name: "x on a bound, inclusive or exclusive",
  run: (ctx) => expectJoins(ctx, BOUNDS, true, USE_INDEX),
};

const nullBounds: Check = {
  name: "a row with a null bound is never a candidate",
  async run(ctx) {
    // the candidates only: every bunched interval reaches these times, so the rows
    // need the walk back over overlapping intervals, which another check is about
    const got = await run(ctx, NULL_BOUNDS);
    expectJoin(NULL_BOUNDS, got, true, USE_INDEX);
    expectCandidates(ctx, NULL_BOUNDS, got, NULL_BOUNDS_MATCHES, "a row whose lo or hi is null matches no row, so leave it out of the index");
  },
};

/** The cost model, with no IO cost: the simulated time is the CPU work. */
const MODEL: QueryOptions = { cluster: { cpu: "model", io: "none" } };

const faster: Check = {
  name: "few candidates, and less than half the nested loop's simulated time",
  async run(ctx) {
    const got = await run(ctx, FAST, MODEL);
    expectJoin(FAST, got, true, USE_INDEX);
    expectSqliteRows(ctx, FAST, got);
    const loop = await run(ctx, FAST, { ...MODEL, settings: { indexedJoins: false } });
    expectJoin(`${FAST}\n(with the setting indexedJoins off)`, loop, false, "kostka uses no join strategy then");
    expectCandidates(ctx, FAST, got, FAST_MATCHES, `give only the rows whose lo and hi hold, and none for a null x (the nested loop checks all ${(EVENTS * 100).toLocaleString("en")} pairs)`);
    if (got.elapsedNs < loop.elapsedNs / 2) return;
    const ms = (ns: number) => `${(ns / 1e6).toFixed(3)} ms`;
    throw new CheckFailure(`${FAST}\ntook ${ms(got.elapsedNs)} of simulated time with ${STRATEGY}, and ${ms(loop.elapsedNs)} as a nested loop: it must take less than half`);
  },
};

const few: Check = {
  name: "one probe row: the nested loop, which costs less than sorting the build rows",
  run: (ctx) => expectJoins(ctx, [FEW], false, "by the estimates, the index costs more than the nested loop here (one probe row, 100 build rows), so plan returns null"),
};

const costly: Check = {
  name: "one probe row, with a condition three times as costly: the index",
  run: (ctx) => expectJoins(ctx, [COSTLY], true, "the condition has 19 nodes, so each pair the nested loop checks costs 57 ns, and by the estimates the index costs less: count the condition's nodes"),
};

/** Each step's own checks. */
export const STEP_1_CHECKS: readonly Check[] = [rightSide, leftSide, otherConjuncts, noRange];
export const STEP_2_CHECKS: readonly Check[] = [overlaps, bounds, nullBounds, faster];
export const STEP_3_CHECKS: readonly Check[] = [few, costly];
