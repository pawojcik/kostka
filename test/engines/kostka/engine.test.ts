// kostka's engine as the registry sees it: its settings are checked when a query
// starts, and it plans for one worker per node.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { KostkaError } from "../../../src/core/errors.ts";
import { kostka, kostkaSettings } from "../../../src/engines/kostka/engine.ts";
import { SimExecution } from "../../../src/engines/kostka/sim.ts";
import { tables } from "../../helpers/db.ts";

describe("kostka's engine", () => {
  test("its settings", () => {
    assert.deepEqual(kostkaSettings({ shufflePartitions: 4, joinStrategy: "shuffle", runtimeFilters: false, indexedJoins: false }), { shufflePartitions: 4, joinStrategy: "shuffle", runtimeFilters: false, indexedJoins: false });
    assert.deepEqual(kostkaSettings({ shufflePartitions: "auto", joinStrategy: undefined }), { shufflePartitions: "auto" });
  });

  test("a wrong setting fails with what it must be", () => {
    const fails = (given: Record<string, unknown>, re: RegExp) => assert.throws(() => kostkaSettings(given), (e: Error) => e instanceof KostkaError && re.test(e.message));
    fails({ shufflePartitions: 0 }, /shufflePartitions must be "auto" or a whole number of at least 1, got 0/);
    fails({ shufflePartitions: 2.5 }, /shufflePartitions must be .* got 2.5/);
    fails({ shufflePartitions: "many" }, /shufflePartitions must be .* got "many"/);
    fails({ joinStrategy: "sideways" }, /joinStrategy must be one of auto, broadcast, shuffle, got "sideways"/);
    fails({ runtimeFilters: "yes" }, /runtimeFilters must be true or false, got "yes"/);
    fails({ indexedJoins: 1 }, /indexedJoins must be true or false, got 1/);
    fails({ workers: 2 }, /kostka has no setting "workers": its settings are shufflePartitions, joinStrategy, runtimeFilters and indexedJoins$/);
  });

  test("it plans for one worker per node", async () => {
    const db = await tables({ t: { columns: [["x", "int"]], rows: [[1], [2]] } });
    for (const [nodes, cores] of [[1, 1], [3, 2]] as const) {
      const e = db.compile("select x from t", { cluster: { nodes, cores } }).start();
      assert.ok(e instanceof SimExecution);
      assert.equal(e.plan.settings.workers, nodes);
      assert.deepEqual(e.workers.map((w) => [w.id, e.nodeOf(w.id)]), Array.from({ length: nodes }, (_, n) => [n, n]));
    }
  });

  test("its kinds of step; a unit of work is a split processed", () => {
    assert.equal(kostka.name, "kostka");
    assert.deepEqual(kostka.unitSteps, ["process"]);
    assert.ok(kostka.unitSteps.every((k) => kostka.steps.some((s) => s.kind === k && s.by === "node")));
    assert.deepEqual(kostka.steps.filter((s) => s.bad).map((s) => s.kind), ["split_failed", "worker_gone", "failed"]);
    assert.equal(new Set(kostka.steps.map((s) => s.kind)).size, kostka.steps.length);
  });
});
