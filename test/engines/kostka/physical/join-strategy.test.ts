// The join strategy registry and its checks, without a query: strategies are kept in
// the order they were registered; a name is in the list once and only a registered
// one can be removed (assertions); chooseStrategy asks them in order and takes the
// first non-null plan, copied and frozen; a plan that is not JSON data is an
// ExtensionError naming the strategy.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ExtensionError } from "../../../../src/core/errors.ts";
import { Field, Literal } from "../../../../src/core/expr.ts";
import {
  MAX_PLAN_DEPTH, chooseStrategy, joinStrategies, jsonCopy, registerJoinStrategy, strategyName, unregisterJoinStrategy,
  type JoinInfo, type JoinStrategy,
} from "../../../../src/engines/kostka/physical/join-strategy.ts";

const info: JoinInfo = {
  how: "inner", condition: new Literal(true, "bool"), left: [new Field("a", "x", 1, "int")], right: [new Field("b", "y", 2, "int")],
  leftRows: 10, rightRows: 5, workers: 2,
};

/** A strategy whose plan is `plan`, recording each call in `asked`. */
const strategy = (name: string, plan: unknown, asked: string[] = []): JoinStrategy => ({
  name, doc: "d",
  plan: () => {
    asked.push(name);
    return plan;
  },
  build: () => null,
  probe: () => [],
});

describe("the join strategy registry", () => {
  test("keeps the strategies in the order they were registered, and removes them by name", () => {
    assert.deepEqual(joinStrategies(), []);
    registerJoinStrategy(strategy("one", null));
    registerJoinStrategy(strategy("two", null));
    try {
      assert.deepEqual(joinStrategies().map((s) => s.name), ["one", "two"]);
    } finally {
      unregisterJoinStrategy("one");
      assert.deepEqual(joinStrategies().map((s) => s.name), ["two"]);
      unregisterJoinStrategy("two");
    }
    assert.deepEqual(joinStrategies(), []);
  });

  test("joinStrategies gives a copy: changing it leaves the registry as it was", () => {
    registerJoinStrategy(strategy("kept", null));
    try {
      const list = joinStrategies() as JoinStrategy[];
      list.pop();
      assert.deepEqual(joinStrategies().map((s) => s.name), ["kept"]);
    } finally {
      unregisterJoinStrategy("kept");
    }
  });

  test("a name registered twice, or removed when it is not registered, fails an assertion", () => {
    registerJoinStrategy(strategy("twice", null));
    try {
      assert.throws(() => registerJoinStrategy(strategy("twice", null)), /internal error: join strategy twice is registered twice/);
    } finally {
      unregisterJoinStrategy("twice");
    }
    assert.throws(() => unregisterJoinStrategy("twice"), /internal error: join strategy twice is removed, but it is not registered/);
  });
});

describe("chooseStrategy", () => {
  test("none registered: null", () => {
    assert.equal(chooseStrategy(info), null);
  });

  test("asks in the order they were registered and takes the first non-null plan, asking no further", () => {
    const asked: string[] = [];
    registerJoinStrategy(strategy("skips", null, asked));
    registerJoinStrategy(strategy("first", { k: [1, "a"] }, asked));
    registerJoinStrategy(strategy("second", 2, asked));
    try {
      const chosen = chooseStrategy(info);
      assert.equal(chosen?.strategy.name, "first");
      assert.deepEqual(chosen?.plan, { k: [1, "a"] });
      assert.deepEqual(asked, ["skips", "first"]);
    } finally {
      for (const n of ["skips", "first", "second"]) unregisterJoinStrategy(n);
    }
  });

  test("every plan null: null, after asking each", () => {
    const asked: string[] = [];
    registerJoinStrategy(strategy("no1", null, asked));
    registerJoinStrategy(strategy("no2", null, asked));
    try {
      assert.equal(chooseStrategy(info), null);
      assert.deepEqual(asked, ["no1", "no2"]);
    } finally {
      for (const n of ["no1", "no2"]) unregisterJoinStrategy(n);
    }
  });

  test("a plan that is not JSON data is an ExtensionError naming the strategy", () => {
    registerJoinStrategy(strategy("odd", new Map()));
    try {
      assert.throws(() => chooseStrategy(info), (e) => e instanceof ExtensionError && /^join strategy odd: plan returned an object that is not a plain object at plan/.test(e.message));
    } finally {
      unregisterJoinStrategy("odd");
    }
  });
});

describe("jsonCopy", () => {
  const s = { name: "s" };

  test("copies JSON data, frozen all the way down", () => {
    const plan = { a: 1, b: [true, null, "x", { c: -2.5 }], d: Object.create(null) as object };
    const copy = jsonCopy(plan, s) as typeof plan;
    assert.equal(JSON.stringify(copy), JSON.stringify(plan));
    assert.notEqual(copy, plan);
    assert.notEqual(copy.b, plan.b);
    assert.ok(Object.isFrozen(copy) && Object.isFrozen(copy.b) && Object.isFrozen(copy.b[3]));
    plan.a = 2;
    assert.equal(copy.a, 1, "a copy: changing the strategy's plan after leaves it as it was");
    for (const v of [null, true, 0, "s"]) assert.equal(jsonCopy(v, s), v);
  });

  test("refuses anything else, saying where", () => {
    const cycle: Record<string, unknown> = {};
    cycle["self"] = cycle;
    const deep: unknown[] = [];
    let at = deep;
    for (let i = 0; i <= MAX_PLAN_DEPTH; i++) {
      const next: unknown[] = [];
      at.push(next);
      at = next;
    }
    const cases: [unknown, RegExp][] = [
      [undefined, /plan returned undefined at plan, which is not JSON data/],
      [() => 1, /plan returned a function at plan,/],
      [NaN, /plan returned NaN at plan,/],
      [Infinity, /plan returned Infinity at plan,/],
      [10n, /plan returned a bigint at plan,/],
      [Symbol("x"), /plan returned a symbol at plan,/],
      [{ a: [1, undefined] }, /plan returned undefined at plan\.a\[1\],/],
      [[1, , 3], /plan returned undefined at plan\[1\],/],
      [new Date(0), /plan returned an object that is not a plain object at plan,/],
      [cycle, /plan returned a value nested more than 64 deep at plan(\.self)+ \(a cycle\?\)/],
      [deep, /nested more than 64 deep/],
    ];
    for (const [v, re] of cases) {
      assert.throws(() => jsonCopy(v, s), (e) => e instanceof ExtensionError && /^join strategy s: /.test(e.message) && re.test(e.message), String(re));
    }
    // MAX_PLAN_DEPTH levels are fine
    assert.doesNotThrow(() => jsonCopy(deep[0], s));
  });
});

test("strategyName names the extension when there is one", () => {
  assert.equal(strategyName({ name: "r" }), "join strategy r");
  assert.equal(strategyName({ name: "r", extension: "e" }), "join strategy r (extension e)");
});
