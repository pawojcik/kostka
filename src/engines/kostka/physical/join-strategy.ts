// Join strategies: how kostka's planner can run a join that has no equality keys
// faster than comparing every probe row with every build row.
//
// A join with no equality in its condition has no hash keys, so HashProbeOp puts the
// whole build side in one bucket and checks the condition on every pair. A
// JoinStrategy offers another way: `plan` looks at the join and says whether it
// applies (and how, as JSON data); `build` makes an index of the build rows once per
// worker; `probe` gives, for one probe row, the positions of the build rows that may
// match. IndexedProbeOp (operators/indexed-probe.ts) does the rest: it checks the
// whole condition on each candidate, so a candidate too many is harmless and only a
// missed match is wrong.
//
// The registry is the list the planner asks, in the order the strategies were
// registered; the first whose `plan` returns non-null is used. Its rules:
// - a name is in the list at most once, and only a registered name can be removed;
// - `chooseStrategy` asks only for a join with a condition and no equality keys,
//   inner or left (the planner decides that), and copies the plan it gets, frozen:
//   a plan that is not JSON data is an ExtensionError naming the strategy.
// A broken registration is a bug (an assertion): extend/ checks what an extension
// gives and says what is wrong before it registers. Every strategy comes from outside
// kostka (an extension), so what it returns is checked here and in the operator.

import { ExtensionError, internal } from "../../../core/errors.ts";
import type { Expr, Field } from "../../../core/expr.ts";
import type { Value } from "../../../core/types.ts";

/** A join a strategy is asked about. */
export interface JoinInfo {
  readonly how: "inner" | "left";
  /** The whole join condition: it has no equality between the two sides. */
  readonly condition: Expr;
  /** The probe side's columns, in row order: a probe row's values. */
  readonly left: readonly Field[];
  /** The build side's columns, in row order: a build row's values. */
  readonly right: readonly Field[];
  /** The optimizer's estimates of each side's rows. */
  readonly leftRows: number;
  readonly rightRows: number;
  /** The workers the query runs on: each builds the index once. */
  readonly workers: number;
}

/** A way to find a probe row's matches among the build rows. `Plan` is what `plan`
 * decided (JSON data); `Index` is what `build` made of the build rows. */
export interface JoinStrategy<Plan = unknown, Index = unknown> {
  /** Lower case letters, digits and _: how plans and the workbench name it. */
  readonly name: string;
  readonly doc: string;
  /** The name of the extension that added it, for messages. */
  readonly extension?: string;
  /** How to run this join with the strategy, or null when it does not apply. */
  plan(join: JoinInfo): Plan | null;
  /** The index of the build side's rows (each a row's values, in the order of
   * `right`): once per worker. */
  build(rows: readonly (readonly Value[])[], plan: Plan): Index;
  /** The positions in the build rows of the rows that may match `row`, each at most
   * once. */
  probe(index: Index, row: readonly Value[], plan: Plan): Iterable<number>;
}

/** A strategy chosen for a join, and its plan: frozen JSON data. */
export interface ChosenStrategy {
  readonly strategy: JoinStrategy;
  readonly plan: unknown;
}

const strategies: JoinStrategy[] = [];

/** Adds `strategy` at the end of the list. A name that is in it already is a bug. */
export function registerJoinStrategy(strategy: JoinStrategy): void {
  if (strategies.some((s) => s.name === strategy.name)) throw internal(`join strategy ${strategy.name} is registered twice`);
  strategies.push(strategy);
}

/** Removes the strategy `name`. A name that is not in the list is a bug. */
export function unregisterJoinStrategy(name: string): void {
  const at = strategies.findIndex((s) => s.name === name);
  if (at < 0) throw internal(`join strategy ${name} is removed, but it is not registered`);
  strategies.splice(at, 1);
}

/** Every registered strategy, in the order they were registered. */
export function joinStrategies(): readonly JoinStrategy[] {
  return [...strategies];
}

/** How a strategy is named in messages: "join strategy range_join (extension x)". */
export function strategyName(s: Pick<JoinStrategy, "name" | "extension">): string {
  return `join strategy ${s.name}${s.extension === undefined ? "" : ` (extension ${s.extension})`}`;
}

/** The first strategy whose `plan` applies to `join`, with a frozen copy of its plan,
 * or null when none does (or none is registered). */
export function chooseStrategy(join: JoinInfo): ChosenStrategy | null {
  for (const strategy of [...strategies]) {
    const plan: unknown = strategy.plan(join);
    if (plan === null) continue;
    return { strategy, plan: jsonCopy(plan, strategy) };
  }
  return null;
}

/** How deep a plan's arrays and objects may nest: deeper is taken for a cycle. */
export const MAX_PLAN_DEPTH = 64;

/** A frozen copy of `value`, which must be JSON data: null, a boolean, a finite
 * number, a string, or arrays and plain objects of them, nested at most
 * MAX_PLAN_DEPTH deep. Anything else is an ExtensionError naming the strategy. */
export function jsonCopy(value: unknown, strategy: Pick<JoinStrategy, "name" | "extension">): unknown {
  const bad = (what: string) => new ExtensionError(`${strategyName(strategy)}: plan returned ${what}, which is not JSON data: return null, a boolean, a finite number, a string, or arrays and plain objects of them`);
  const copy = (v: unknown, depth: number, path: string): unknown => {
    if (depth > MAX_PLAN_DEPTH) throw bad(`a value nested more than ${MAX_PLAN_DEPTH} deep at ${path} (a cycle?)`);
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw bad(`${v} at ${path}`);
      return v;
    }
    // Array.from visits holes too, as undefined, so a sparse array is refused
    if (Array.isArray(v)) return Object.freeze(Array.from(v, (x, i) => copy(x, depth + 1, `${path}[${i}]`)));
    if (typeof v === "object") {
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw bad(`an object that is not a plain object at ${path}`);
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = copy(x, depth + 1, `${path}.${k}`);
      return Object.freeze(out);
    }
    throw bad(`${typeof v === "undefined" ? "undefined" : `a ${typeof v}`} at ${path}`);
  };
  return copy(value, 0, "plan");
}
