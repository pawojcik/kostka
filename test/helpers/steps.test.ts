// stepsToDone (test/helpers/steps.ts): the number of steps until a query is done, the
// same on every run, so that after one step fewer the query is still running.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDatabase } from "../../src/node.ts";
import { tables } from "./db.ts";
import { stepsToDone } from "./steps.ts";

describe("stepsToDone", () => {
  test("a query is running one step before the count, and done at it", async () => {
    const db = await tables({ t: { columns: [["x", "int"]], rows: [[1], [2], [3], [2]] } }, 2);
    const start = () => db.compile("select x, count(*) from t group by x", { cluster: { nodes: 2, cpu: "model" } }).start();
    const steps = await stepsToDone(start());
    assert.ok(steps > 1, `${steps} steps`);
    assert.equal(await stepsToDone(start()), steps, "the same on every run");
    const e = start();
    for (let i = 0; i < steps - 1; i++) await e.step();
    assert.ok(!e.done, "running one step before the count");
    await e.step();
    assert.ok(e.done, "done at the count");
  });

  test("a query that is done takes no more steps", async () => {
    const db = openDatabase();
    await db.createTable("t", [["x", "int"]]);
    const e = db.compile("select x from t", { cluster: { nodes: 1, cpu: "model" } }).start();
    await e.run();
    assert.equal(await stepsToDone(e), 0);
  });
});
