// kostka's steps and rows must not change when the code around it moves (ADR 0001):
// every SQL-vs-SQLite query on 1, 3 and 4 nodes, with the cost model, against a
// fixture (test/fixtures/golden-kostka.json). It was recorded before the engine
// seam, again when a node's cores, network and disk became separate resources used
// by threads, and again when a transfer between two nodes began to book both ends:
// the simulated times changed then, by design (and with them the order of some
// steps and of an unsorted result's rows), and the step counts did not. With 2 cores
// per node a worker runs 2 splits at once, so those runs have their own entries
// ("<key> · 2 cores"), recorded when the worker began to run a split per core: their
// times differ from 1 core's, and so do some steps' order and one query's step count.
// It was recorded again when the coordinator's limit became 2 × cores splits per
// worker, of every pipeline together (it was 2 per worker and per pipeline): an
// assign step's text says what the worker holds, and 6 runs' step counts changed
// (5 of them on 2 cores, where a worker now holds 4 splits). It was recorded again
// when a worker began to prefetch its queued splits' input: the times changed, and
// with them the order of some steps, which worker some splits went to (and so some
// steps' texts, and the float sums of 3 queries' rows, added in another order), and
// one run's step count (214 to 209 on 4 nodes, 1 core). It was recorded again when
// kostka's hash join began to charge the cost model for each evaluation of a join's
// residual condition: the times of the one query with a residual (a.id < b.id)
// changed, in its 6 entries, and nothing else (its steps and rows, times masked, did
// not).
// The local test tier runs every query on 4 nodes with 1 core.
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Database } from "../../src/api/database.ts";
import { sqlCaseTables } from "../helpers/sql-cases.ts";
import { GOLDEN_CASES, GOLDEN_FIXTURE, goldenOf, type GoldenRun } from "../helpers/golden.ts";
import { pick } from "../helpers/tier.ts";

const fixture = JSON.parse(readFileSync(GOLDEN_FIXTURE, "utf8")) as Record<string, GoldenRun>;

describe("kostka's steps and rows, against the fixture", () => {
  let db: Database;
  before(async () => {
    db = await sqlCaseTables();
  });
  // the cases on the third configuration (4 nodes) only, in the local tier
  const cases = pick(GOLDEN_CASES, (c) => c.key.startsWith("2: "));
  for (const cores of pick([1, 2], [0])) for (const c of cases) {
    test(`${c.key} · ${cores} core${cores === 1 ? "" : "s"}`, async () => {
      const o = { ...c.config, cluster: { ...c.config.cluster, cores, cpu: "model" as const } };
      const e = db.compile(c.sql, o).start();
      const rows = await e.run();
      const want = fixture[cores === 1 ? c.key : `${c.key} · ${cores} cores`];
      assert.ok(want, `the fixture has ${c.key} on ${cores} cores`);
      assert.deepEqual(goldenOf(e.events, rows), want);
    });
  }
});
