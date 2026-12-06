// The range_join tutorial: each step's checks fail on its starter code (the earlier
// steps' code taken from the solution) and pass on the reference solution, with no
// other extension installed; each check fails on a copy of the solution broken the way
// it is about, and that copy passes every other check up to its step; the checks'
// tables reach the cases they are for; the reference solution gives as many
// candidates as there are matches, which is what the step 2 checks allow; the
// example strategy of step 1 works; the example table holds the 15-minute slots of
// January 2024; with the reference solution, the example join of trips and slots gives
// the same rows as the nested loop in under a fifth of its simulated time (a sample of
// trips here; in the full tier a day of the NYC taxi trips, as the whole month takes
// minutes as a nested loop); each step's example runs after "Try it" has created the
// slots, with only the taxi tables loaded; and the tutorial opens on the Learn tab
// with no other tutorial passed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { openNodeSqlite } from "../../src/catalog/node-sqlite.ts";
import { loadTables, referenceRows, type CheckEnv, type CheckResult } from "../../src/extend/checks.ts";
import { installExtension } from "../../src/extend/extension.ts";
import { runChecks } from "../../src/extend/run-checks.ts";
import { addStepStarter } from "../../src/extend/tutorial.ts";
import { TUTORIALS } from "../../src/extend/tutorials/index.ts";
import * as C from "../../src/extend/tutorials/range-join/checks.ts";
import { RANGE_JOIN as T } from "../../src/extend/tutorials/range-join/tutorial.ts";
import { TIMESTAMP_DIFF } from "../../src/extend/tutorials/timestamp-diff/tutorial.ts";
import { joinStrategies } from "../../src/engines/kostka/engine.ts";
import { formatTimestamp, parseTimestamp, type Value } from "../../src/core/types.ts";
import { FILES as TAXI_FILES, SCHEMA as TAXI_SCHEMA } from "../../src/loaders/taxi/load.ts";
import type { Database } from "../../src/api/database.ts";
import type { QueryOptions } from "../../src/api/query.ts";
import type { Execution } from "../../src/execution/engine.ts";
import { openDatabase } from "../../src/node.ts";
import { Session } from "../../src/ui/session.ts";
import { currentStep, freshState, readState, stepStatus, writeState, type KeyValueStore } from "../../src/ui/app/learn-state.ts";
import { full, pick } from "../helpers/tier.ts";

const dir = new URL("../../src/extend/tutorials/range-join/", import.meta.url);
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
const env = (): CheckEnv => ({ db: openDatabase(), reference: openNodeSqlite() });
const failures = (results: readonly CheckResult[]) => results.filter((r) => r.status === "failed").map((r) => `${r.check}: ${r.status === "failed" ? r.message : ""}`);
const strategies = () => joinStrategies().map((s) => s.name);

test("the tutorial is listed last, names files that exist, and brings the slots table", () => {
  assert.deepEqual(TUTORIALS.map((t) => t.id), ["timestamp-diff", "pruning-ranges", "range-join"]);
  assert.equal(T.steps.length, 3);
  for (const name of [T.starter, ...T.steps.map((s) => s.solution)]) file(name);
  assert.deepEqual(T.steps.map((s) => s.checks.length), [4, 4, 2]);
  assert.equal(T.steps.at(-1)?.solution, "solution.ts", "the last step's solution is the reference solution");
  assert.deepEqual(T.exampleTables.map((t) => t.name), ["slots"]);
  assert.ok(T.steps.every((s) => /\bjoin slots s\b/.test(s.example)), "every step's example joins the slots");
});

test("the slots are the 15-minute slots of January 2024, each from its start to the next one's", () => {
  const rows = C.SLOTS.rows;
  assert.deepEqual(C.SLOTS.columns, [["start", "timestamp"], ["stop", "timestamp"], ["label", "string"]]);
  assert.equal(rows.length, 2976);
  assert.deepEqual(rows[0], [parseTimestamp("2024-01-01 00:00:00"), parseTimestamp("2024-01-01 00:15:00"), "2024-01-01 00:00"]);
  assert.deepEqual(rows.at(-1), [parseTimestamp("2024-01-31 23:45:00"), parseTimestamp("2024-02-01 00:00:00"), "2024-01-31 23:45"]);
  assert.ok(rows.every((r, i) => i === 0 || r[0] === rows[i - 1]![1]), "each starts where the one before stops");
});

describe("each step", () => {
  // the local tier runs step 1's starter only (the broken copy below runs step 2's
  // checks); the full tier every step's starter and solution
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
      assert.deepEqual(strategies(), [], "no other extension's strategy is registered");
      assert.deepEqual(failures(await runChecks(T, n, file(step.solution), env())), []);
      assert.deepEqual(strategies(), [], "uninstalled after");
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

const FLIP_BLOCK = `        if (at(a, join.left) < 0) {
          [a, b] = [b, a];
          op = flipped;
        }
`;
const BOUND_OPS = `        if (op === ">" || op === ">=") lo ??= { at: r, inclusive: op === ">=" };
        else hi ??= { at: r, inclusive: op === "<=" };`;
const HI_TEST = "if (p.hiInclusive ? x <= hi : x < hi) out.push(index.order[k]!);";

/** One broken copy per check: the check it is about, what is wrong, the copy, and,
 * for some, the message the check fails with. */
const BROKEN: readonly (readonly [check: string, what: string, source: string, message?: RegExp])[] = [
  ["x on the right of the comparisons", "does not turn a comparison around", broken([FLIP_BLOCK, ""]),
    /^select e\.id eid, e\.t, s\.id sid from events e join bands s on s\.lo < e\.t and s\.hi > e\.t\nran as .*HashProbe\(inner, 0 key\(s\)\).*; expected IndexedProbe\(range_join, …\): .*turn a comparison around/],
  ["x on the left, with", "takes only < and > as bounds", broken([BOUND_OPS, `        if (op === ">") lo ??= { at: r, inclusive: false };
        else if (op === "<") hi ??= { at: r, inclusive: false };`])],
  ["other conjuncts beside the range", "applies only to a condition of two conjuncts", broken(["      let x = -1;\n", "      if (conjuncts(join.condition).length !== 2) return null;\n      let x = -1;\n"])],
  ["a condition with no range", "returns a plan with one bound", broken(["if (lo === null || hi === null) return null;", "if (lo === null && hi === null) return null;"])],
  ["overlapping intervals", "gives only the last row whose lo holds", broken(["k >= 0 && index.los[k]! >= x - index.width; k--", "k >= 0 && k === end - 1; k--"]),
    /^select e\.id eid, e\.t, s\.id sid from events e join bands s on s\.lo <= e\.t and e\.t < s\.hi\ngave \d+ rows, expected 807\n {2}missing: \(/],
  ["x on a bound", "takes an inclusive hi as exclusive", broken([HI_TEST, "if (x < hi) out.push(index.order[k]!);"])],
  ["a row with a null bound", "keeps rows with a null bound in the index", broken(["        if (typeof lo !== \"number\" || typeof hi !== \"number\") return;\n", ""]),
    /^select .* from events e left join bunched b .*\nprobe gave \d+ candidates for \d+ pairs that match: a row whose lo or hi is null matches no row/],
  ["few candidates", "gives every row whose lo holds, whatever its hi", broken([HI_TEST, "out.push(index.order[k]!);"]),
    /^select .* from events e join spans s .*\nprobe gave \d+ candidates for 234 pairs that match: give only the rows whose lo and hi hold/],
  ["one probe row: the nested loop", "uses the index whatever it costs", broken(["      if (!worthIt(join)) return null;\n", ""]),
    /\nran as .*IndexedProbe\(range_join, left\).*; expected the nested loop, HashProbe\(…, 0 key\(s\)\): by the estimates/],
  ["one probe row, with a condition three times as costly", "counts every condition as 7 nodes", broken(["const check = NODE_NS * nodes(join.condition);", "const check = NODE_NS * 7;"])],
];

/** The step (from 1) of the check whose name starts with `about`. */
function stepOfCheck(about: string): number {
  const at = T.steps.findIndex((s) => s.checks.some((c) => c.name.startsWith(about)));
  assert.ok(at >= 0, `a check is about "${about}"`);
  return at + 1;
}

describe("each check fails on a solution broken the way it is about, and only that check", () => {
  const all = T.steps.flatMap((s) => s.checks.map((c) => c.name));
  // the local tier runs the copy with no walk back over overlapping intervals (a check
  // of step 2, so step 1's checks run on it too); the full tier one for every check
  const copies = pick(BROKEN, [4]);

  for (const [about, what, source, message] of copies) {
    test(`${what}: fails "${about}…"`, async () => {
      const results = await runChecks(T, stepOfCheck(about), source, env());
      const target = results.filter((r) => r.check.startsWith(about));
      assert.equal(target.length, 1, `one check is about "${about}"`);
      const r = target[0]!;
      assert.ok(r.status === "failed", `${what} fails "${about}"`);
      if (message) assert.match(r.message, message);
      // the copy loads, and is wrong in that way only: every other check of its step
      // passes (an earlier step's may not, as the copy's index is the last step's)
      assert.deepEqual(failures(results.filter((x) => x !== r && x.step === r.step)), [], `${what}: every other check of its step passes`);
      assert.deepEqual(strategies(), [], "uninstalled after");
    });
  }

  test("there is one broken copy per check", () => {
    assert.equal(BROKEN.length, all.length);
    assert.deepEqual(all.filter((c) => BROKEN.filter(([about]) => c.startsWith(about)).length !== 1), [], "each check has exactly one copy");
    assert.ok(copies.length >= 1);
    assert.equal(BROKEN.filter(([, , , message]) => message).length, 5, "five copies say what their message is");
  });
});

test("the reference solution gives as many candidates as there are matches, which the step 2 checks allow, and the starter every pair", async () => {
  const e = env();
  await loadTables(T.tables, e);
  const candidates = async (source: string, sql: string) => {
    const ext = await installExtension(source, "count");
    try {
      const run = e.db.compile(sql).start();
      await run.run();
      const ops = (run.state() as unknown as { pipelines: { ops: { label: string; state: { candidates?: number } }[] }[] }).pipelines.flatMap((p) => p.ops);
      const op = ops.find((o) => o.label.startsWith("IndexedProbe(range_join,"));
      assert.ok(op, `${sql} uses range_join`);
      return op.state.candidates;
    } finally {
      ext.uninstall();
    }
  };
  const count = (sql: string) => Number(referenceRows(e.reference, sql)[0]?.[0]);
  for (const [sql, matches] of [[C.FAST, C.FAST_MATCHES], [C.NULL_BOUNDS, C.NULL_BOUNDS_MATCHES]] as const) {
    assert.ok(count(matches) > 100, `${matches}: ${count(matches)}`);
    assert.equal(await candidates(SOLUTION, sql), count(matches), sql);
    // step 1's solution gives every build row
    const pairs = count(sql.includes("bunched") ? "select count(*) n from events where t <= 20" : "select count(*) n from events") * count(`select count(*) n from ${sql.includes("bunched") ? "bunched" : "spans"}`);
    assert.equal(await candidates(file("solution-1.ts"), sql), pairs, `${sql}: every pair`);
  }
});

describe("the checks' tables reach their cases", () => {
  test("every join gives rows, bands overlap, spans are hit on both bounds, and the null rows are there", async () => {
    const e = env();
    await loadTables(T.tables, e);
    const sqls = [...C.RIGHT_SIDE, ...C.LEFT_SIDE, ...C.OTHER_CONJUNCTS, ...C.NO_RANGE, ...C.OVERLAPS, ...C.BOUNDS, C.FAST, C.NULL_BOUNDS, C.FEW, C.COSTLY];
    for (const sql of sqls) assert.ok(referenceRows(e.reference, sql).length > 0, `${sql} gives rows`);
    const count = (sql: string) => Number(referenceRows(e.reference, sql)[0]?.[0]);
    assert.ok(count("select count(*) n from (select e.id from events e join bands s on s.lo <= e.t and e.t < s.hi group by e.id having count(*) > 1) x") > 20, "some times are in several bands");
    assert.ok(count("select count(*) n from bands where lo is null or hi is null") >= 4, "some bands have a null bound");
    assert.ok(count("select count(*) n from events where t is null") >= 5, "some events have no time");
    for (const bound of ["lo", "hi"]) assert.ok(count(`select count(*) n from events e join spans s on e.t = s.${bound}`) > 20, `times fall on spans' ${bound}`);
    // each bound's kind changes the rows
    const rows = C.BOUNDS.map((sql) => JSON.stringify(referenceRows(e.reference, `${sql} order by eid, sid`)));
    assert.equal(new Set(rows).size, 3, "each way of writing the bounds keeps other rows");
    assert.ok(count("select count(*) n from bunched where lo is null or hi is null") >= 3);
    // so a probe that skips the test of hi gives no candidate too many there: the
    // null bounds check is about the null rows only
    assert.equal(count("select count(*) n from bunched where lo is not null and hi is not null and (lo > 0 or hi <= 20)"), 0, "every bunched interval holds the times from 0 to 20");
    assert.ok(count("select count(*) n from events where t <= 20 and t < 15") > 3, "times below the null-lo rows' hi, which a kept null row would reach");
  });

  test("the estimates the strategy sees for step 3's joins: one probe row, the 100 bands", async () => {
    const e = env();
    await loadTables(T.tables, e);
    const seen: { leftRows: number; rightRows: number; workers: number }[] = [];
    const spy = `export default function install(kostka) {
  kostka.joins.register({ name: "spy", doc: "", plan(join) { globalThis.__seen.push({ leftRows: join.leftRows, rightRows: join.rightRows, workers: join.workers }); return null; }, build: () => null, probe: () => [] });
}`;
    const g = globalThis as { __seen?: unknown };
    g.__seen = seen;
    const ext = await installExtension(spy, "spy");
    try {
      for (const sql of [C.FEW, C.COSTLY]) await e.db.compile(sql).start().run();
    } finally {
      ext.uninstall();
      delete g.__seen;
    }
    assert.equal(seen.length, 2);
    for (const s of seen) {
      assert.ok(s.leftRows >= 0.9 && s.leftRows <= 1.5, `about one probe row: ${s.leftRows}`);
      assert.deepEqual([s.rightRows, s.workers], [100, 1]);
    }
  });
});

test("the example strategy of step 1's instructions works: below gives the rows of x < hi", async () => {
  const code = /```ts\n([\s\S]*?)```/.exec(T.steps[0]!.instructions)?.[1];
  assert.ok(code !== undefined && code.includes('name: "below"'), "step 1 has the example");
  const e = env();
  await loadTables(T.tables, e);
  const ext = await installExtension(code, "example");
  try {
    const sql = "select e.id eid, s.id sid from events e join bands s on e.t < s.hi";
    const run = e.db.compile(sql).start();
    const rows = await run.run();
    assert.match(run.explain(), /IndexedProbe\(below, inner\)/);
    const want = referenceRows(e.reference, sql);
    assert.ok(want.length > 1000);
    const key = (r: readonly Value[]) => r.join(",");
    assert.deepEqual(rows.map(key).sort(), want.map(key).sort());
  } finally {
    ext.uninstall();
  }
});

/** A Database with `n` taxi trips spread evenly over January 2024 (from 00:03:07, so
 * that none falls on the start of a slot), in the taxi tables' columns, and no
 * zones. */
async function sampleTrips(n: number): Promise<Database> {
  const db = openDatabase();
  for (const table of ["trips", "zones"]) {
    const columns = TAXI_SCHEMA[table];
    assert.ok(columns, `the taxi schema has ${table}`);
    await db.createTable(table, columns);
  }
  const first = parseTimestamp("2024-01-01 00:03:07")!;
  const stepUs = Math.floor((31 * 86_400_000_000 - 3_600_000_000) / n);
  await db.append("trips", Array.from({ length: n }, (_, i) => {
    const pickup = first + i * stepUs;
    return [pickup, pickup + 900_000_000, 1 + (i % 6), 1 + (i % 9) * 0.7, 1 + (i % 5), 2, "card", 10, 2, 0, 12];
  }));
  assert.ok(n === 0 || formatTimestamp(first + (n - 1) * stepUs) < "2024-02-01", "the sample is in January");
  return db;
}

/** The example join of trips and slots, with `o`, with the reference solution and
 * without it (the nested loop): the same rows, and with it under a fifth of the
 * simulated time. */
async function expectFifth(db: Database, where: string, o: QueryOptions): Promise<void> {
  const sql = `select s.label, count(*) trips from trips t join slots s on t.pickup_time >= s.start and t.pickup_time < s.stop ${where} group by s.label`;
  const ext = await installExtension(SOLUTION, "solution");
  let index: Execution;
  try {
    index = db.compile(sql, o).start();
    await index.run();
  } finally {
    ext.uninstall();
  }
  assert.match(index.explain(), /IndexedProbe\(range_join, inner\)/);
  const loop = db.compile(sql, o).start();
  await loop.run();
  assert.match(loop.explain(), /HashProbe\(inner, 0 key\(s\)\)/);
  const key = (r: readonly Value[]) => r.join(",");
  assert.ok(index.result().length > 10, `${index.result().length} slots with trips`);
  assert.deepEqual(index.result().map(key).sort(), loop.result().map(key).sort());
  assert.ok(index.elapsedNs < loop.elapsedNs / 5, `${index.elapsedNs / 1e6} ms with range_join, ${loop.elapsedNs / 1e6} ms as a nested loop`);
}

/** The taxi tables from the files in docs/taxi. */
const taxiFiles = () => Object.fromEntries(Object.entries(TAXI_FILES).map(([t, p]) => [t, new Uint8Array(readFileSync(new URL(`../../docs/${p}`, import.meta.url)))]));

if (full) {
  test("on a day of the NYC taxi trips, the example join with the reference solution: the nested loop's rows, in under a fifth of its simulated time", async () => {
    // a day, not the month: the month's 100,000 trips × 2,976 slots take minutes as a
    // nested loop
    const s = new Session(openDatabase());
    await s.loadTaxi(taxiFiles());
    await s.createMissingTables(T.exampleTables);
    await expectFifth(s.db, "where t.pickup_time < timestamp '2024-01-02 00:00:00'", { cluster: { cpu: "model" } });
  });
} else {
  test("on a sample of 100 trips, the example join with the reference solution: the nested loop's rows, in under a fifth of its simulated time (with no IO cost)", async () => {
    // the local tier's sample is small, so the IO of reading the two tables, the same
    // for both, would hide the join's own time: the cost model alone, here
    const db = await sampleTrips(100);
    await new Session(db).createMissingTables(T.exampleTables);
    await expectFifth(db, "", { cluster: { cpu: "model", io: "none" } });
  });
}

test(`each step's example runs after "Try it" with that step's solution, with only the taxi tables loaded (${full ? "the NYC taxi trips" : "a sample of 6,000 trips"}), using range_join`, async () => {
  // more trips than slots, so that join_reorder keeps the slots as the build side of
  // the inner joins, as with the NYC taxi trips
  const s = full ? new Session(openDatabase()) : new Session(await sampleTrips(6000));
  if (full) await s.loadTaxi(taxiFiles());
  assert.deepEqual(s.tables().map((t) => t.name).sort(), ["trips", "zones"], "only the taxi tables");
  assert.deepEqual(await s.createMissingTables(T.exampleTables), ["slots"], "Try it creates the slots");
  const ran: number[] = [];
  for (const [i, step] of T.steps.entries()) {
    await s.installExtension(file(step.solution), T.id);
    try {
      const q = s.db.compile(step.example).start();
      const rows = await q.run();
      // step 1's example is a left join, the others inner joins
      const how = i === 0 ? "left" : "inner";
      assert.ok(q.explain().includes(`IndexedProbe(range_join, ${how})`), `step ${i + 1}'s example uses range_join: ${q.explain()}`);
      assert.ok(rows.length >= 1, `step ${i + 1}'s example gave no rows`);
      ran.push(i + 1);
    } finally {
      s.uninstallExtension();
    }
  }
  assert.deepEqual(ran, [1, 2, 3], "every step's example ran");
});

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
