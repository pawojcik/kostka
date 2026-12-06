// The extension API: the one `kostka` object an extension's `install(kostka)` is
// given, and through which it adds what it adds. It is a facade: each member is a hook
// that already exists in the domain (the function registry, the rule registry, kostka's
// join strategy registry, the expression and plan classes, the errors, the time
// units), gathered in one place, and `createApi(scope)` builds the object for one
// install, whose `register`s go through that install's scope (extension.ts), so what
// they add can be removed again.
//
// The object is frozen, all the way down, and `functions.lookup` gives a frozen copy
// of a function, so an extension can't change a built-in or what another extension
// sees. The domain's own classes are shared as they are, so that `instanceof` works:
// `errors.ExecutionError`, and the expression and plan node classes in `expr` and
// `plan`. Their objects are immutable by contract (readonly), not frozen, since a Scan
// holds the catalog's objects; the scope checks that a rule left its plan as it was.
// The builders (`expr.call`, `expr.and`, `expr.literal`, `plan.filter`) check what
// they are given, since the extension's types are gone once it is loaded, and say
// what is wrong with an ExtensionError.
// `kostka.docs` lists every member with its signature and doc, for the reference
// panel; a test checks that the members and the docs agree.

import { ExecutionError, ExtensionError } from "../core/errors.ts";
import { Call, Cast, ColumnRef, Expr, Literal, conjuncts, isCall, refIds } from "../core/expr.ts";
import { TypeMismatch, callOf, lookupFunction, overloads, strict, type ScalarFunction } from "../core/functions/index.ts";
import { COLUMN_TYPES, DAY_US, fitsType, isDataType, type DataType, type Value } from "../core/types.ts";
import { Filter, Join, PlanNode, Scan, explain, idsOf } from "../sql/plan.ts";
import { rewritePlan, type Rule } from "../sql/optimizer/rule.ts";
import type { ExtensionScope } from "./extension.ts";
import type { JoinStrategy } from "../engines/kostka/engine.ts";

// the types an extension's code names: `import type { JoinStrategy } from "kostka"`
export type { JoinInfo, JoinStrategy } from "../engines/kostka/engine.ts";
export type { ColumnRef, Expr } from "../core/expr.ts";
export type { DataType, Value } from "../core/types.ts";
export type { PlanNode } from "../sql/plan.ts";

/** One member of the extension API, as the reference shows it. */
export interface ApiDoc {
  /** Its path in the `kostka` object: "functions.register". */
  readonly name: string;
  readonly signature: string;
  readonly doc: string;
}

/** The extension API an extension's `install` is given. */
export interface Kostka {
  readonly functions: {
    readonly register: (fn: ScalarFunction) => void;
    readonly overloads: typeof overloads;
    readonly strict: typeof strict;
    readonly lookup: (name: string) => ScalarFunction | undefined;
  };
  readonly rules: {
    readonly register: (rule: Rule, options?: { readonly before?: string }) => void;
  };
  readonly joins: {
    // any Plan and Index: each strategy picks its own
    readonly register: <Plan, Index>(strategy: JoinStrategy<Plan, Index>) => void;
  };
  readonly expr: {
    readonly ColumnRef: typeof ColumnRef;
    readonly Literal: typeof Literal;
    readonly Call: typeof Call;
    readonly Cast: typeof Cast;
    readonly isCall: typeof isCall;
    readonly conjuncts: typeof conjuncts;
    readonly and: (...exprs: Expr[]) => Expr;
    readonly call: (name: string, args: readonly Expr[]) => Call;
    readonly literal: (value: Value, type: DataType) => Literal;
  };
  readonly plan: {
    readonly Filter: typeof Filter;
    readonly Scan: typeof Scan;
    readonly Join: typeof Join;
    readonly filter: (child: PlanNode, condition: Expr) => Filter;
    readonly rewritePlan: typeof rewritePlan;
    readonly explain: typeof explain;
  };
  readonly errors: {
    readonly ExecutionError: typeof ExecutionError;
  };
  readonly time: {
    readonly SECOND_US: number;
    readonly MINUTE_US: number;
    readonly HOUR_US: number;
    readonly DAY_US: number;
  };
  readonly docs: readonly ApiDoc[];
}

const SECOND_US = 1_000_000;

/** Every member of the API, in the order the reference lists them: what
 * `kostka.docs` holds, and what the Learn tab's Reference panel shows. */
export const API_DOCS: readonly ApiDoc[] = [
  {
    name: "functions.register",
    signature: "register(fn: ScalarFunction): void",
    doc: "Adds a scalar function: { name, category, doc, signature?, resolve }. The name must not be a function already. It is removed when the extension is uninstalled.",
  },
  {
    name: "functions.overloads",
    signature: "overloads(list: Overload[], name?: string): resolve",
    doc: "Builds `resolve` from a table of signatures ({ args, rest?, returns, impl or compile }): a call takes the first one its argument types match exactly, else the first they widen to.",
  },
  {
    name: "functions.strict",
    signature: "strict(impl: (...args: Value[]) => Value): compile",
    doc: "Makes a null-propagating `compile` from an `impl` that sees only non-null arguments: a null argument gives null. `overloads` does this for an overload with `impl`.",
  },
  {
    name: "functions.lookup",
    signature: "lookup(name: string): ScalarFunction | undefined",
    doc: "A frozen copy of the function registered under that name, built in or from an extension, or undefined.",
  },
  {
    name: "rules.register",
    signature: "register(rule: Rule, options?: { before?: string }): void",
    doc: "Adds an optimizer rule: { name, doc, apply }. It runs when a query is compiled, to a fixpoint, just before the built-in rule `before` names (filter_pushdown, file_pruning, join_reorder, projection_pushdown, topn), or after all of them. The name must not be a rule already. It is removed when the extension is uninstalled.",
  },
  {
    name: "joins.register",
    signature: "register(strategy: JoinStrategy): void",
    doc: "Adds a join strategy to kostka's engine: { name, doc, plan, build, probe }. For a join with no equality between its sides, the planner asks each strategy, in the order they were registered, and uses the first whose plan returns non-null; kostka then builds its index once per worker, probes it for each row, and checks the whole condition on each candidate. The Spark-style engine does not use it. The name must not be a join strategy already. It is removed when the extension is uninstalled.",
  },
  { name: "expr.ColumnRef", signature: "class ColumnRef extends Expr", doc: "A column, by its id: { id, name, type }. Test a node with `e instanceof kostka.expr.ColumnRef`." },
  { name: "expr.Literal", signature: "class Literal extends Expr", doc: "A constant: { value, type }. Build one with kostka.expr.literal." },
  { name: "expr.Call", signature: "class Call extends Expr", doc: "A call of a function or an operator: { name, args, type }. Operators are named as in SQL, in lower case: \"=\", \"<\", \">=\", \"and\", \"like\". Build one with kostka.expr.call." },
  { name: "expr.Cast", signature: "class Cast extends Expr", doc: "A cast of `child` to `type`: written CAST(x AS type), or added by kostka, as when a date is compared with a timestamp." },
  { name: "expr.isCall", signature: "isCall(e: Expr, name: string): e is Call", doc: "Whether `e` is a call of the function or operator `name`." },
  { name: "expr.conjuncts", signature: "conjuncts(e: Expr): Expr[]", doc: "The parts of `a AND b AND …`, or [e] when `e` is not an AND." },
  { name: "expr.and", signature: "and(...exprs: Expr[]): Expr", doc: "`a AND b AND …` of one or more boolean expressions." },
  {
    name: "expr.call",
    signature: "call(name: string, args: Expr[]): Call",
    doc: "A call of a function or operator by its name, as a query would write it: the arguments are cast as SQL casts them (an int to a float, a date to a timestamp). Arguments of types the function does not take are an ExtensionError.",
  },
  { name: "expr.literal", signature: "literal(value: Value, type: DataType): Literal", doc: "A constant of a type: literal(3, \"int\"), literal(19737, \"date\"), literal(null, \"string\")." },
  { name: "plan.Filter", signature: "class Filter extends PlanNode", doc: "Keeps the rows of `child` for which `condition` is true. Build one with kostka.plan.filter." },
  { name: "plan.Scan", signature: "class Scan extends PlanNode", doc: "Reads a table's files: { table, schema }. File pruning narrows the files it reads." },
  { name: "plan.Join", signature: "class Join extends PlanNode", doc: "Joins `left` and `right`: { left, right, how, condition }, how one of \"inner\", \"left\", \"cross\"." },
  { name: "plan.filter", signature: "filter(child: PlanNode, condition: Expr): Filter", doc: "A new Filter of `child` by a boolean `condition` on the columns `child` outputs." },
  {
    name: "plan.rewritePlan",
    signature: "rewritePlan(plan: PlanNode, fn: (node: PlanNode) => PlanNode | null): { plan, changed }",
    doc: "Visits the plan from the top down. Where `fn` returns a node, that node takes the place of the one it was given, and the visit goes on into its children; null leaves the node as it was. Returns what a rule's apply returns.",
  },
  { name: "plan.explain", signature: "explain(plan: PlanNode): string", doc: "The plan as an indented tree, one node a line, with every node's columns." },
  {
    name: "errors.ExecutionError",
    signature: "new ExecutionError(message: string)",
    doc: "The error a function throws for a bad value at run time (an unknown unit, a value out of range). The query stops with it, as with a built-in function's error.",
  },
  { name: "time.SECOND_US", signature: "SECOND_US: number", doc: "Microseconds in a second: a timestamp is whole microseconds since 1970-01-01." },
  { name: "time.MINUTE_US", signature: "MINUTE_US: number", doc: "Microseconds in a minute." },
  { name: "time.HOUR_US", signature: "HOUR_US: number", doc: "Microseconds in an hour." },
  { name: "time.DAY_US", signature: "DAY_US: number", doc: "Microseconds in a day. A date is whole days since 1970-01-01." },
];

/** The types the API's members take, as the reference shows them: `signature` holds
 * the type's shape. Only the fields an extension sets are listed (a ScalarFunction's
 * `operator` and `format` are for the built-ins). */
export const API_TYPES: readonly ApiDoc[] = [
  {
    name: "ScalarFunction",
    signature: `{
  name: string;          // lower case letters, digits and _
  category: "arithmetic" | "comparison" | "logic" | "string" | "date" | "math" | "conditional";
  doc: string;           // one line, for completion and the reference
  signature?: string;    // "twice(x int) → int"
  resolve: Resolve;      // build it with kostka.functions.overloads
}`,
    doc: "What register takes. The name must not be a function already.",
  },
  {
    name: "Overload",
    signature: `{
  args: DataType[];      // the arguments' types
  rest?: DataType;       // the type of any further arguments
  returns: DataType;     // the result's type
  impl?: (...args: Value[]) => Value;  // sees no null: a null argument gives null
}`,
    doc: "One signature of a function, for overloads. A call takes the first overload its argument types match exactly, else the first they widen to (an int to a float, a date to a timestamp).",
  },
  {
    name: "DataType and Value",
    signature: `"int"        number, whole
"float"      number
"string"     string
"bool"       boolean
"date"       number: whole days since 1970-01-01
"timestamp"  number: whole microseconds since 1970-01-01
null         any type's null`,
    doc: "Each SQL type, and the JavaScript value impl gets and returns for it.",
  },
  {
    name: "Rule",
    signature: `{
  name: string;          // lower case letters, digits and _
  doc: string;           // one line, for the query tab's rule list
  apply(plan: PlanNode): { plan: PlanNode; changed: boolean };
}`,
    doc: "What rules.register takes. apply never changes the plan it is given: it returns that plan, or a new one with the same output columns (ids, names and order) and the same rows. It runs again until it returns changed: false, at most 100 times.",
  },
  {
    name: "JoinStrategy",
    signature: `{
  name: string;          // lower case letters, digits and _
  doc: string;           // one line, for the operator view
  plan(join: JoinInfo): Plan | null;              // null: it does not apply
  build(rows: Value[][], plan: Plan): Index;      // once per worker
  probe(index: Index, row: Value[], plan: Plan): Iterable<number>;
}`,
    doc: "What joins.register takes. plan's result must be JSON data; build gets the build side's rows and plan's result; probe gives the positions in those rows (whole numbers from 0, each at most once) of the rows that may match the probe row. Every candidate is checked against the whole condition, so a candidate too many costs time but never a wrong row; a match left out is a wrong result. Rows and the plan are frozen.",
  },
  {
    name: "JoinInfo",
    signature: `{
  how: "inner" | "left";
  condition: Expr;       // the whole join condition, with no equality between the sides
  left: Field[];         // the probe side's columns, in the order of a probe row
  right: Field[];        // the build side's columns, in the order of a build row
  leftRows: number;      // the optimizer's estimates of each side's rows
  rightRows: number;
  workers: number;       // each one builds the index
}`,
    doc: "The join a strategy's plan is asked about. A ColumnRef in the condition names a column by its id: the field with that id in left or right says which side it is on, and its index there is its position in a row.",
  },
  {
    name: "Expr",
    signature: `every Expr   { type: DataType; children(): Expr[]; toString(): string }
ColumnRef    { id: number; name: string }   // id: the column's identity
Literal      { value: Value }
Call         { name: string; args: Expr[] }
Cast         { child: Expr }`,
    doc: "An expression: a tree of these nodes, immutable. Two ColumnRefs with the same id are the same column.",
  },
  {
    name: "PlanNode",
    signature: `every node   { schema: Field[]; children(): PlanNode[] }
Field        { name: string; id: number; type: DataType }
Filter       { child: PlanNode; condition: Expr }
Scan         { table: string }
Join         { left: PlanNode; right: PlanNode; how: string; condition: Expr | null }`,
    doc: "A node of the logical plan, immutable: `schema` is its output columns, and `field.id` is the id a ColumnRef of that column has.",
  },
];

/** The `kostka` object for one install: what it registers goes into `scope`. */
export function createApi(scope: ExtensionScope): Kostka {
  return deepFreeze({
    functions: {
      register: (fn: ScalarFunction) => scope.register(fn),
      overloads,
      strict,
      // a frozen copy: the registry's own object would let an extension change a
      // built-in for every query, and uninstall would not undo it
      lookup: (name: string) => {
        const fn = lookupFunction(name);
        return fn && Object.freeze({ ...fn });
      },
    },
    rules: {
      register: (rule: Rule, options?: { readonly before?: string }) => scope.registerRule(rule, options),
    },
    joins: {
      register: (strategy: unknown) => scope.registerJoinStrategy(strategy),
    },
    expr: {
      ColumnRef, Literal, Call, Cast, isCall, conjuncts,
      and: (...exprs: Expr[]) => and(scope.extension, exprs),
      call: (name: string, args: readonly Expr[]) => checkedCall(scope.extension, name, args),
      literal: (value: Value, type: DataType) => literal(scope.extension, value, type),
    },
    plan: {
      Filter, Scan, Join,
      filter: (child: PlanNode, condition: Expr) => filter(scope.extension, child, condition),
      rewritePlan, explain,
    },
    errors: { ExecutionError },
    time: { SECOND_US, MINUTE_US: 60 * SECOND_US, HOUR_US: 3600 * SECOND_US, DAY_US },
    docs: API_DOCS.map((d) => ({ ...d })),
  });
}

/** `kostka.expr.call`: a call of the function `name`, bound as the analyzer binds
 * one. Arguments of the wrong types are an ExtensionError naming the call, not the
 * TypeMismatch the analyzer turns into an error at a query's position. */
function checkedCall(extension: string, name: unknown, args: unknown): Call {
  const what = `kostka.expr.call(${JSON.stringify(name)}) in ${extension}`;
  if (typeof name !== "string") throw new ExtensionError(`${what}: the name must be a string`);
  if (!Array.isArray(args) || !args.every((a) => a instanceof Expr)) {
    throw new ExtensionError(`${what}: the arguments must be an array of expressions (kostka.expr nodes)`);
  }
  const fn = lookupFunction(name);
  if (!fn) throw new ExtensionError(`${what}: there is no function or operator ${name}`);
  try {
    return callOf(fn, args);
  } catch (e) {
    if (!(e instanceof TypeMismatch)) throw e;
    throw new ExtensionError(`kostka.expr.call(${JSON.stringify(name)}, [${args.map((a) => a.type).join(", ")}]) in ${extension}: ${e.message}`, { cause: e });
  }
}

/** `kostka.expr.and`: `a AND b AND …` of one or more boolean expressions. */
function and(extension: string, exprs: readonly unknown[]): Expr {
  const [first, ...rest] = exprs;
  if (!(first instanceof Expr) || first.type !== "bool") {
    throw new ExtensionError(`kostka.expr.and in ${extension}: give it one or more boolean expressions`);
  }
  // each further one is checked as an argument of the operator and
  return rest.reduce<Expr>((out, e) => checkedCall(extension, "and", [out, e]), first);
}

/** `kostka.expr.literal`: a constant of a type, its value checked against the type. */
function literal(extension: string, value: unknown, type: unknown): Literal {
  const what = `kostka.expr.literal(${String(value)}, ${JSON.stringify(type)}) in ${extension}`;
  if (typeof type !== "string" || !isDataType(type)) throw new ExtensionError(`${what}: the type must be one of ${COLUMN_TYPES.join(", ")}, null`);
  if (!fitsType(value, type)) throw new ExtensionError(`${what}: the value is not a value of type ${type} (see DataType and Value)`);
  return new Literal(value, type);
}

/** `kostka.plan.filter`: a new Filter, its child and condition checked. */
function filter(extension: string, child: unknown, condition: unknown): Filter {
  const what = `kostka.plan.filter in ${extension}`;
  if (!(child instanceof PlanNode)) throw new ExtensionError(`${what}: the child must be a plan node`);
  if (!(condition instanceof Expr) || condition.type !== "bool") throw new ExtensionError(`${what}: the condition must be a boolean expression`);
  const ids = idsOf(child);
  const missing = [...refIds(condition)].filter((id) => !ids.has(id));
  if (missing.length) {
    throw new ExtensionError(`${what}: the condition ${condition.toString()} uses columns its child does not output (ids ${missing.join(", ")})`);
  }
  return new Filter(child, condition);
}

/** `o`, with it and every plain object and array in it frozen. Functions and classes
 * (the domain's own) are left as they are. */
function deepFreeze<T extends object>(o: T): T {
  for (const v of Object.values(o)) if (typeof v === "object" && v !== null) deepFreeze(v);
  return Object.freeze(o);
}
