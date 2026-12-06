// The extension API's expressions and plans (kostka.expr, kostka.plan): the domain's
// own classes and functions, and builders that check what they are given and say
// what is wrong with an ExtensionError.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ExtensionError } from "../../src/core/errors.ts";
import { Call, Cast, ColumnRef, Literal, conjuncts, isCall } from "../../src/core/expr.ts";
import { createApi } from "../../src/extend/api.ts";
import { ExtensionScope } from "../../src/extend/extension.ts";
import { rewritePlan } from "../../src/sql/optimizer/rule.ts";
import { Filter, Join, Scan, explain } from "../../src/sql/plan.ts";
import { tables } from "../helpers/db.ts";

const kostka = createApi(new ExtensionScope("builds", () => null));
const { call, literal, and } = kostka.expr;

const db = await tables({ t: { columns: [["x", "int"], ["d", "date"]], rows: [[1, 19737]] } });
// the logical plan: a Project over a Scan of x and d
const plan = db.compile("select x, d from t", { rules: [] }).logical;
const scan = plan.children()[0];
assert.ok(scan instanceof Scan, "the plan has the shape the tests need");
const [x, d] = scan.schema.map((f) => f.ref());
assert.ok(x && d);

test("expr and plan hold the domain's own classes and functions", () => {
  assert.deepEqual(
    [kostka.expr.ColumnRef, kostka.expr.Literal, kostka.expr.Call, kostka.expr.Cast, kostka.expr.isCall, kostka.expr.conjuncts],
    [ColumnRef, Literal, Call, Cast, isCall, conjuncts],
  );
  assert.deepEqual([kostka.plan.Filter, kostka.plan.Scan, kostka.plan.Join, kostka.plan.rewritePlan, kostka.plan.explain], [Filter, Scan, Join, rewritePlan, explain]);
});

describe("kostka.expr.call", () => {
  test("binds by name and casts as SQL does", () => {
    const sum = call("+", [x, literal(1.5, "float")]);
    assert.ok(sum instanceof Call && sum.name === "+" && sum.type === "float");
    assert.ok(sum.args[0] instanceof Cast, "the int is cast to a float");
    assert.equal(call("date_trunc", [literal("day", "string"), d]).type, "date", "the overload for a date");
  });

  test("with arguments of the wrong types is an ExtensionError naming the call", () => {
    assert.throws(() => call("date_trunc", [x, x]), (e) => e instanceof ExtensionError && /^kostka\.expr\.call\("date_trunc", \[int, int\]\) in builds: date_trunc expects/.test(e.message));
  });

  test("refuses an unknown name and arguments that are not expressions", () => {
    assert.throws(() => call("no_such_fn", [x]), (e) => e instanceof ExtensionError && /call\("no_such_fn"\) in builds: there is no function or operator no_such_fn/.test(e.message));
    // the casts are the point: an extension's code, its types stripped, can do this
    const loose = call as (name: unknown, args: unknown) => unknown;
    assert.throws(() => loose(3, [x]), (e) => e instanceof ExtensionError && /the name must be a string/.test(e.message));
    assert.throws(() => loose("upper", "x"), (e) => e instanceof ExtensionError && /the arguments must be an array of expressions/.test(e.message));
    assert.throws(() => loose("upper", [{ type: "string" }]), (e) => e instanceof ExtensionError && /the arguments must be an array of expressions/.test(e.message));
  });
});

describe("kostka.expr.literal", () => {
  test("makes a constant of a type", () => {
    const three = literal(3, "int");
    assert.deepEqual([three.value, three.type], [3, "int"]);
    assert.equal(literal(null, "string").type, "string");
    assert.equal(literal(null, "null").type, "null");
  });

  test("refuses a value that is not of its type, and an unknown type", () => {
    const loose = literal as (value: unknown, type: unknown) => unknown;
    const cases: [unknown, unknown, RegExp][] = [
      [1.5, "int", /the value is not a value of type int/], ["2024-01-01", "date", /not a value of type date/],
      [1, "null", /not a value of type null/], [undefined, "int", /not a value of type int/],
      [1, "integer", /the type must be one of int, float, string, bool, date, timestamp, null/],
    ];
    for (const [value, type, re] of cases) {
      assert.throws(() => loose(value, type), (e) => e instanceof ExtensionError && /^kostka\.expr\.literal\(/.test(e.message) && re.test(e.message), `${String(value)} ${String(type)}`);
    }
  });
});

describe("kostka.expr.and", () => {
  const a = call(">", [x, literal(0, "int")]), b = call("<", [x, literal(9, "int")]);

  test("joins one or more boolean expressions", () => {
    assert.equal(and(a), a);
    assert.deepEqual(conjuncts(and(a, b, a)), [a, b, a]);
  });

  test("refuses none, and one that is not boolean", () => {
    assert.throws(() => and(), (e) => e instanceof ExtensionError && /kostka\.expr\.and in builds: give it one or more boolean expressions/.test(e.message));
    assert.throws(() => and(x), (e) => e instanceof ExtensionError && /one or more boolean expressions/.test(e.message));
    assert.throws(() => and(a, x), (e) => e instanceof ExtensionError && /call\("and", \[bool, int\]\)/.test(e.message), "a later one");
  });
});

describe("kostka.plan.filter", () => {
  const cond = call(">", [x, literal(0, "int")]);

  test("builds a Filter of a boolean condition on its child's columns", () => {
    const f = kostka.plan.filter(scan, cond);
    assert.ok(f instanceof Filter && f.child === scan && f.condition === cond);
  });

  test("refuses a child that is not a node, a condition that is not boolean, and columns its child lacks", () => {
    const loose = kostka.plan.filter as (child: unknown, condition: unknown) => unknown;
    assert.throws(() => loose(cond, cond), (e) => e instanceof ExtensionError && /kostka\.plan\.filter in builds: the child must be a plan node/.test(e.message));
    assert.throws(() => loose(scan, x), (e) => e instanceof ExtensionError && /the condition must be a boolean expression/.test(e.message));
    const elsewhere = new ColumnRef(999, "z", "bool");
    assert.throws(() => loose(scan, elsewhere), (e) => e instanceof ExtensionError && /the condition z#999 uses columns its child does not output \(ids 999\)/.test(e.message));
  });
});
