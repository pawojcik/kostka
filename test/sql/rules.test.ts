// The rule registry (sql/optimizer/rules.ts): with nothing added it holds the built-in
// rules in their order; an added rule goes just before the built-in rule it names, or
// last; only an added rule can be removed; its assertions. And `optimize`'s limit on
// passes: an internal error for a built-in rule, an ExtensionError for an extension's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExecutionError, ExtensionError } from "../../src/core/errors.ts";
import { MAX_ITERATIONS, optimize, type Rule } from "../../src/sql/optimizer/rule.ts";
import { BUILT_IN_RULES, allRules, isBuiltInRule, registerRule, unregisterRule } from "../../src/sql/optimizer/rules.ts";
import type { PlanNode } from "../../src/sql/plan.ts";
import { tables } from "../helpers/db.ts";

const BUILT_INS = ["filter_pushdown", "file_pruning", "join_reorder", "projection_pushdown", "topn"];

const names = () => allRules().map((r) => r.name);

/** A rule that never changes anything. */
const noop = (name: string): Rule => ({ name, doc: name, apply: (plan) => ({ plan, changed: false }) });

test("with nothing added, allRules is the built-in rules in their order", () => {
  assert.deepEqual(names(), BUILT_INS);
  assert.deepEqual(BUILT_IN_RULES.map((r) => r.name), BUILT_INS);
  for (const name of BUILT_INS) assert.ok(isBuiltInRule(name), name);
  assert.equal(isBuiltInRule("pruning_ranges"), false);
});

test("allRules is a copy: changing it changes nothing", () => {
  const list = allRules();
  assert.throws(() => (list as Rule[]).push(noop("x")), TypeError, "a frozen copy can't grow");
  assert.deepEqual(names(), BUILT_INS);
});

test("an added rule goes before the built-in it names, after rules added there earlier; with no before, last", () => {
  registerRule(noop("first_before_pruning"), "file_pruning");
  registerRule(noop("last_one"), null);
  registerRule(noop("second_before_pruning"), "file_pruning");
  registerRule(noop("before_all"), "filter_pushdown");
  try {
    assert.deepEqual(names(), [
      "before_all", "filter_pushdown", "first_before_pruning", "second_before_pruning", "file_pruning", "join_reorder",
      "projection_pushdown", "topn", "last_one",
    ]);
  } finally {
    for (const n of ["first_before_pruning", "last_one", "second_before_pruning", "before_all"]) unregisterRule(n);
  }
  assert.deepEqual(names(), BUILT_INS, "removed again");
});

test("the registry's assertions: a name twice, an unknown before, removing a built-in or a stranger", () => {
  assert.throws(() => registerRule(noop("topn"), null), (e) => e instanceof ExecutionError && /internal error: rule topn is registered twice/.test(e.message));
  assert.throws(() => registerRule(noop("x"), "no_such_rule"), /internal error: rule x is registered before no_such_rule, which is not a built-in rule/);
  registerRule(noop("added"), null);
  try {
    // before names a built-in rule only, not an added one
    assert.throws(() => registerRule(noop("y"), "added"), /not a built-in rule/);
  } finally {
    unregisterRule("added");
  }
  assert.throws(() => unregisterRule("topn"), /internal error: the built-in rule topn can't be removed/);
  assert.throws(() => unregisterRule("added"), /internal error: rule added is removed but is not registered/);
  assert.deepEqual(names(), BUILT_INS);
});

test("a rule that never stops reporting changed: an internal error if built in, an ExtensionError if an extension's", async () => {
  const db = await tables({ t: { columns: [["x", "int"]], rows: [[1]] } });
  const plan = db.compile("select x from t", { rules: [] }).logical;
  let passes = 0;
  const forever = (extension?: string): Rule => ({
    name: "forever", doc: "", ...(extension === undefined ? {} : { extension }),
    apply: (p: PlanNode) => {
      passes++;
      return { plan: p, changed: true };
    },
  });
  assert.throws(() => optimize(plan, [forever()]), (e) => e instanceof ExecutionError && !(e instanceof ExtensionError)
    && e.message === `internal error: rule forever did not reach a fixpoint in ${MAX_ITERATIONS} iterations`);
  assert.equal(passes, MAX_ITERATIONS);
  assert.throws(() => optimize(plan, [forever("mine")]), (e) => e instanceof ExtensionError
    && e.message === `rule forever (extension mine) still reported changed after ${MAX_ITERATIONS} passes: return changed: false when there is nothing left to do`);
  assert.equal(passes, 2 * MAX_ITERATIONS);
});
