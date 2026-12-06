// Join strategies on kostka's engine, through queries: a join with no equality keys
// runs as IndexedProbeOp when a registered strategy applies, and the Spark-style
// engine still runs it as a BroadcastNestedLoopJoin, with the same rows as SQLite on
// both (inner and left joins, 2 workers of 2 cores, more probe splits than workers).
// A join with keys never asks, nor does any join with the setting indexedJoins off;
// strategies are asked in the order they were registered; the index is built once
// per worker; candidates that don't match never
// reach the output; the cost model makes an index that gives every row cost at least
// the nested loop, and one that gives only the matches less; a worker stopped at many
// steps gives the same rows; a strategy that breaks its contract stops the query with
// an ExtensionError naming it.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import type { Database } from "../../../src/api/database.ts";
import type { QueryOptions } from "../../../src/api/query.ts";
import { ExtensionError } from "../../../src/core/errors.ts";
import type { Value } from "../../../src/core/types.ts";
import { joinStrategies, registerJoinStrategy, unregisterJoinStrategy, type JoinInfo, type JoinStrategy } from "../../../src/engines/kostka/engine.ts";
import { assertSameRows } from "../../helpers/compare.ts";
import { sqliteCopy, tables } from "../../helpers/db.ts";
import { stepsToDone } from "../../helpers/steps.ts";
import { pick } from "../../helpers/tier.ts";

let db: Database;
let sqlite: DatabaseSync;
before(async () => {
  // 200 events (t, some null) in 10 files; 40 slots [lo, hi) in 2 files, overlapping,
  // some empty, some with a null bound
  db = await tables({
    ev: { columns: [["id", "int"], ["t", "int"]], rows: Array.from({ length: 200 }, (_, i) => [i + 1, i % 17 === 5 ? null : (i * 37) % 101]) },
    slots: { columns: [["sid", "int"], ["lo", "int"], ["hi", "int"]], rows: Array.from({ length: 40 }, (_, i) => [i + 1, i % 13 === 7 ? null : (i * 7) % 100, (i * 7) % 100 + (i % 5) * 4]) },
  }, 20);
  sqlite = await sqliteCopy(db);
});
after(() => assert.deepEqual(joinStrategies(), [], "every test unregisters what it registered"));

const INNER = "select e.id, s.sid from ev e join slots s on s.lo <= e.t and e.t < s.hi";
const LEFT = "select e.id, s.sid from ev e left join slots s on s.lo <= e.t and e.t < s.hi";
const KEYS = "select e.id, s.sid from ev e join slots s on s.sid = e.id and s.lo <= e.t";
const CROSS = "select e.id, s.sid from ev e cross join slots s where e.id < 3";
const KOSTKA: QueryOptions = { cluster: { nodes: 2, cores: 2, batchRows: 16 } };
const SPARK: QueryOptions = { engine: "spark", cluster: { nodes: 2, cores: 2, batchRows: 16 } };
const MODEL: QueryOptions = { cluster: { nodes: 2, cores: 2, batchRows: 16, cpu: "model" } };

interface RangePlan {
  readonly x: number;
  readonly lo: number;
  readonly hi: number;
}

/** A strategy for `lo <= t AND t < hi`, found by column name (t on the probe side, lo
 * and hi on the build side), whose probe gives what `candidates` picks from the build
 * rows: the matches, every row, or the matches and more. It counts its calls. */
function range(name: string, candidates: "matches" | "every" | "extra" = "matches") {
  const s = {
    name, doc: "a test's range strategy", builds: 0, plans: [] as JoinInfo[],
    plan(join: JoinInfo): RangePlan | null {
      this.plans.push(join);
      const x = join.left.findIndex((f) => f.name === "t");
      const lo = join.right.findIndex((f) => f.name === "lo"), hi = join.right.findIndex((f) => f.name === "hi");
      return x < 0 || lo < 0 || hi < 0 ? null : { x, lo, hi };
    },
    build(rows: readonly (readonly Value[])[]): readonly (readonly Value[])[] {
      this.builds++;
      return rows;
    },
    probe(rows: readonly (readonly Value[])[], row: readonly Value[], p: RangePlan): number[] {
      const x = row[p.x] ?? null;
      const out: number[] = [];
      rows.forEach((r, i) => {
        const lo = r[p.lo] ?? null, hi = r[p.hi] ?? null;
        const match = x !== null && lo !== null && hi !== null && lo <= x && x < hi;
        // "extra": every other row too, matching or not
        if (candidates === "every" || match || (candidates === "extra" && i % 2 === 0)) out.push(i);
      });
      return out;
    },
  };
  return s;
}

/** Runs `fn` with `strategies` registered, and unregisters them after. */
async function using<T>(strategies: readonly JoinStrategy[], fn: () => Promise<T>): Promise<T> {
  for (const s of strategies) registerJoinStrategy(s);
  try {
    return await fn();
  } finally {
    for (const s of strategies) unregisterJoinStrategy(s.name);
  }
}

/** Runs `sql` on kostka, with its rows, its operators and its state. */
async function kostka(sql: string, o: QueryOptions = KOSTKA) {
  const e = db.compile(sql, o).start();
  const rows = await e.run();
  const state = e.state() as unknown as { elapsed_ms: number; pipelines: { index: number; splits: { total: number }; ops: { label: string; state: Record<string, unknown>; metrics: { time_ms: { cpu: number } } }[] }[]; units: { pipeline: number; worker: number }[] };
  const ops = state.pipelines.flatMap((p) => p.ops.map((op) => ({ ...op, pipeline: p })));
  return { rows, state, ops, labels: ops.map((op) => op.label), explain: e.explain() };
}

const want = (sql: string) => sqlite.prepare(sql).all().map((r) => Object.values(r as object)) as Value[][];

describe("a join with no equality keys and a strategy that applies", () => {
  for (const [how, sql] of [["inner", INNER], ["left", LEFT]] as const) {
    test(`${how}: IndexedProbe on kostka, BroadcastNestedLoopJoin on the Spark-style engine, the same rows as SQLite on both`, async () => {
      const s = range("range");
      await using([s], async () => {
        const k = await kostka(sql);
        assert.ok(k.labels.includes(`IndexedProbe(range, ${how})`), k.labels.join(", "));
        assert.ok(!k.labels.some((l) => l.startsWith("HashProbe")), k.labels.join(", "));
        const expected = want(sql);
        assert.ok(expected.length > 50, `${expected.length} rows`);
        assertSameRows(k.rows, expected, "kostka");
        const spark = db.compile(sql, SPARK).start();
        assert.match(spark.explain(), /BroadcastNestedLoopJoin/);
        assert.doesNotMatch(spark.explain(), /IndexedProbe/);
        assertSameRows(await spark.run(), expected, "spark");
        // it was asked with the join's facts
        const p = s.plans[0];
        assert.ok(p);
        assert.equal(p.how, how);
        assert.deepEqual([p.left.map((f) => f.name), p.right.map((f) => f.name), p.workers], [["id", "t"], ["sid", "lo", "hi"], 2]);
        assert.ok(p.leftRows > p.rightRows && p.rightRows > 0, `estimates ${p.leftRows}, ${p.rightRows}`);
        assert.match(p.condition.display(), /<=.*AND.*</);
      });
    });
  }

  test("left: a probe row with no match among extra candidates is padded", async () => {
    const s = range("extra", "extra");
    await using([s], async () => {
      const k = await kostka(LEFT);
      const op = k.ops.find((o) => o.label === "IndexedProbe(extra, left)");
      assert.ok(op);
      assert.ok(Number(op.state["candidates"]) > Number(op.state["matches"]), "some candidates did not match");
      assert.ok(Number(op.state["padded_rows"]) > 0, "some rows were padded");
      assertSameRows(k.rows, want(LEFT));
      // inner: the extra candidates never reach the output
      assertSameRows((await kostka(INNER)).rows, want(INNER));
    });
  });

  test("with the setting indexedJoins off, the join is a nested loop and no strategy is asked; on, the strategy runs", async () => {
    const s = range("off");
    await using([s], async () => {
      const off = await kostka(INNER, { ...KOSTKA, settings: { indexedJoins: false } });
      assert.ok(off.labels.includes("HashProbe(inner, 0 key(s))"), off.labels.join(", "));
      assert.ok(!off.labels.some((l) => l.startsWith("IndexedProbe")), off.labels.join(", "));
      assert.equal(s.plans.length, 0, "the strategy was not asked");
      assertSameRows(off.rows, want(INNER));
      const on = await kostka(INNER, { ...KOSTKA, settings: { indexedJoins: true } });
      assert.ok(on.labels.includes("IndexedProbe(off, inner)"), on.labels.join(", "));
    });
  });

  test("the index is built once per worker that probes, not once per split", async () => {
    const s = range("once");
    await using([s], async () => {
      const k = await kostka(INNER);
      const op = k.ops.find((o) => o.label.startsWith("IndexedProbe"));
      assert.ok(op);
      const workers = new Set(k.state.units.filter((u) => u.pipeline === op.pipeline.index).map((u) => u.worker));
      assert.ok(op.pipeline.splits.total > workers.size, `${op.pipeline.splits.total} splits on ${workers.size} workers`);
      assert.equal(workers.size, 2);
      assert.equal(s.builds, workers.size);
      assert.equal(op.state["builds"], workers.size);
    });
  });

  test("under the cost model: every row as a candidate costs at least the nested loop; only the matches cost less", async () => {
    const nested = await kostka(INNER, MODEL);
    const time = (k: typeof nested, prefix: string) => {
      const op = k.ops.find((o) => o.label.startsWith(prefix));
      assert.ok(op, `${prefix} in ${k.labels.join(", ")}`);
      return { op: op.metrics.time_ms.cpu, query: k.state.elapsed_ms };
    };
    const loop = time(nested, "HashProbe(inner, 0 key(s))");
    const every = await using([range("every", "every")], async () => time(await kostka(INNER, MODEL), "IndexedProbe"));
    const matches = await using([range("matches")], async () => time(await kostka(INNER, MODEL), "IndexedProbe"));
    assert.ok(every.op >= loop.op && every.query >= loop.query, `every row: ${JSON.stringify(every)}, the nested loop: ${JSON.stringify(loop)}`);
    assert.ok(matches.op < loop.op / 2 && matches.query < loop.query, `only the matches: ${JSON.stringify(matches)}, the nested loop: ${JSON.stringify(loop)}`);
  });

  test("a worker stopped at any step: the same rows", async () => {
    await using([range("recover")], async () => {
      const o: QueryOptions = { cluster: { nodes: 2, cores: 2, batchRows: 16, cpu: "model" } };
      const expected = want(INNER);
      const steps = await stepsToDone(db.compile(INNER, o).start());
      // every third step before the query is done; the local tier stops at one of them
      const stops = pick(Array.from({ length: Math.ceil(steps / 3) }, (_, i) => i * 3), [3]);
      let tried = 0, reran = 0;
      for (const at of stops) {
        const e = db.compile(INNER, o).start();
        for (let i = 0; i < at; i++) await e.step();
        assert.ok(!e.done, `running after ${at} steps`);
        e.stopNode(at % 2);
        assertSameRows(await e.run(), expected, `stopped node ${at % 2} after ${at} steps`);
        tried++;
        if ((e.state() as unknown as { splits: { attempt: number }[] }).splits.some((x) => x.attempt > 1)) reran++;
      }
      assert.equal(tried, stops.length);
      assert.ok(reran > 0, "some split ran again");
    });
  });
});

describe("when strategies are asked", () => {
  /** A strategy whose plan throws: asking it fails the query. */
  const throwing: JoinStrategy = { name: "throws", doc: "", plan: () => { throw new Error("asked"); }, build: () => null, probe: () => [] };

  test("a join with keys, or a cross join, never asks: the plan is the one with none registered", async () => {
    for (const sql of [KEYS, CROSS]) {
      const none = await kostka(sql);
      const asked = await using([throwing], () => kostka(sql));
      assert.deepEqual(asked.labels, none.labels, sql);
      assert.ok(none.labels.some((l) => l.startsWith("HashProbe")), sql);
      assertSameRows(asked.rows, want(sql), sql);
    }
    // the check sees a join it does ask about
    await assert.rejects(using([throwing], () => kostka(INNER)), /asked/);
  });

  test("with none registered, a join with no keys is a nested loop: HashProbe with no keys", async () => {
    const k = await kostka(INNER);
    assert.ok(k.labels.includes("HashProbe(inner, 0 key(s))"), k.labels.join(", "));
    assertSameRows(k.rows, want(INNER));
  });

  test("in the order they were registered: the first non-null plan is used", async () => {
    const asked: string[] = [];
    const named = (name: string, applies: boolean) => {
      const s = range(name);
      return { ...s, plan: (j: JoinInfo) => (asked.push(name), applies ? s.plan(j) : null) };
    };
    await using([named("no", false), named("yes", true), named("later", true)], async () => {
      const k = await kostka(INNER);
      assert.ok(k.labels.includes("IndexedProbe(yes, inner)"), k.labels.join(", "));
      assert.deepEqual(asked, ["no", "yes"]);
    });
    asked.length = 0;
    await using([named("later", true), named("yes", true)], async () => {
      assert.ok((await kostka(INNER)).labels.includes("IndexedProbe(later, inner)"));
      assert.deepEqual(asked, ["later"]);
    });
  });
});

describe("a strategy that breaks its contract stops the query with an ExtensionError naming it", () => {
  const broken = (name: string, change: Partial<JoinStrategy>): JoinStrategy => ({ ...range(name), ...change } as JoinStrategy);
  const cases: [string, Partial<JoinStrategy>, RegExp][] = [
    ["a plan that is not JSON data", { plan: () => ({ at: new Date(0) }) }, /^join strategy bad: plan returned an object that is not a plain object at plan\.at/],
    ["a candidate out of range", { probe: () => [40] }, /^join strategy bad: probe gave the candidate 40, which is not a position in the build rows: give whole numbers from 0 to 39$/],
    ["a candidate that is not a whole number", { probe: () => [1.5] }, /^join strategy bad: probe gave the candidate 1\.5, which is not a position/],
    ["a candidate given twice", { probe: () => [3, 3] }, /^join strategy bad: probe gave the candidate 3 twice for one row/],
    ["more candidates than build rows", { probe: () => [...Array.from({ length: 40 }, (_, i) => i), 0] }, /^join strategy bad: probe gave more than 40 candidates for one row/],
  ];
  for (const [what, change, re] of cases) {
    test(what, async () => {
      await using([broken("bad", change)], async () => {
        await assert.rejects(kostka(INNER), (e) => e instanceof ExtensionError && re.test(e.message));
      });
    });
  }
});
