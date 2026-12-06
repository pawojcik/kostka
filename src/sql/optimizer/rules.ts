// The rule registry, and the two small rules.
//
// The registry is the list `optimize` runs, in order: the built-in rules, in the order
// they must run (BUILT_IN_RULES), and the rules extensions added (extend/), each just
// before the built-in rule it named, or after every built-in rule. Its rules:
// - a name is in the list at most once;
// - the built-ins stay in their order, and only an added rule can be removed;
// - an added rule goes before a built-in rule (the one it names), after any rule
//   added before that one earlier, so rules added to the same place run in the order
//   they were added.
// A broken rule here is a bug (an assertion): extend/ checks what an extension gives
// and says what is wrong before it registers.

import { refIds, refIdsOf } from "../../core/expr.ts";
import { internal } from "../../core/errors.ts";
import { Aggregate, Filter, Join, Limit, Project, Scan, Sort, TopN, idsOf, type PlanNode } from "../plan.ts";
import { FilePruning } from "./file-pruning.ts";
import { FilterPushdown } from "./filter-pushdown.ts";
import { JoinReorder } from "./join-reorder.ts";
import { rewritePlan, type Rule } from "./rule.ts";

/** Makes every Scan read only the columns something above it uses. The root keeps
 * its output; `count(*)` alone reads no columns at all. */
export class ProjectionPushdown implements Rule {
  readonly name = "projection_pushdown";
  readonly doc = "Makes each scan read only the columns the query uses.";

  apply(plan: PlanNode) {
    const out = this.prune(plan, idsOf(plan));
    if (out.schema.map((f) => f.id).join() !== plan.schema.map((f) => f.id).join()) {
      throw internal("projection pushdown changed the output");
    }
    return { plan: out, changed: out !== plan };
  }

  private prune(node: PlanNode, needed: Set<number>): PlanNode {
    const union = (...sets: Iterable<number>[]) => {
      const out = new Set<number>();
      for (const s of sets) for (const x of s) out.add(x);
      return out;
    };
    let kids: PlanNode[];
    if (node instanceof Scan) {
      const keep = node.schema.flatMap((f, i) => (needed.has(f.id) ? [i] : []));
      return keep.length === node.schema.length ? node : node.derive({ keep });
    } else if (node instanceof Filter) {
      kids = [this.prune(node.child, union(needed, refIds(node.condition)))];
    } else if (node instanceof Sort || node instanceof TopN) {
      kids = [this.prune(node.child, union(needed, refIdsOf(node.keys.map((k) => k.expr))))];
    } else if (node instanceof Limit) {
      kids = [this.prune(node.child, needed)];
    } else if (node instanceof Project) {
      // Outputs nothing above uses are dropped too (the root needs all of its own).
      const keep = node.schema.flatMap((f, i) => (needed.has(f.id) ? [i] : []));
      const exprs = keep.map((i) => node.exprs[i]!);
      const child = this.prune(node.child, refIdsOf(exprs));
      if (keep.length === node.schema.length) return child === node.child ? node : node.withChildren([child]);
      return new Project(child, exprs, keep.map((i) => node.schema[i]!));
    } else if (node instanceof Aggregate) {
      kids = [this.prune(node.child, union(refIdsOf(node.keys), refIdsOf(node.aggs)))];
    } else if (node instanceof Join) {
      const used = union(needed, node.condition ? refIds(node.condition) : []);
      const l = idsOf(node.left), r = idsOf(node.right);
      kids = [this.prune(node.left, new Set([...used].filter((i) => l.has(i)))), this.prune(node.right, new Set([...used].filter((i) => r.has(i))))];
    } else {
      return node;
    }
    return kids.every((k, i) => k === node.children()[i]) ? node : node.withChildren(kids);
  }
}

/** Limit(Sort(x)) -> TopN(x): the sort keeps only the best n rows. */
export class TopNFusion implements Rule {
  readonly name = "topn";
  readonly doc = "Fuses ORDER BY with LIMIT into a top-n that keeps only the best n rows.";

  apply(plan: PlanNode) {
    return rewritePlan(plan, (node) => (node instanceof Limit && node.child instanceof Sort
      ? new TopN(node.child.child, node.child.keys, node.n) : null));
  }
}

/** The built-in rules, in the order they run. */
export const BUILT_IN_RULES: readonly Rule[] = [
  new FilterPushdown(), new FilePruning(), new JoinReorder(), new ProjectionPushdown(), new TopNFusion(),
];

/** The rules `optimize` runs, in order: the built-ins and the added ones. */
const registry: Rule[] = [...BUILT_IN_RULES];

/** Every rule, in the order `optimize` runs them: a frozen copy of the list. */
export function allRules(): readonly Rule[] {
  return Object.freeze([...registry]);
}

/** Whether `name` is a built-in rule's name (what `registerRule`'s `before` takes). */
export function isBuiltInRule(name: string): boolean {
  return BUILT_IN_RULES.some((r) => r.name === name);
}

/** Adds `rule` just before the built-in rule named `before` (after any rule added
 * there earlier), or after every rule when `before` is null. A name in the list
 * already, or a `before` that is not a built-in rule, is a bug (an assertion). */
export function registerRule(rule: Rule, before: string | null): void {
  if (registry.some((r) => r.name === rule.name)) throw internal(`rule ${rule.name} is registered twice`);
  if (before === null) {
    registry.push(rule);
    return;
  }
  if (!isBuiltInRule(before)) throw internal(`rule ${rule.name} is registered before ${before}, which is not a built-in rule`);
  const at = registry.findIndex((r) => r.name === before);
  // a built-in is never removed, so it is in the list
  if (at < 0) throw internal(`the built-in rule ${before} is missing from the registry`);
  registry.splice(at, 0, rule);
}

/** Removes the added rule `name`. A built-in rule, or a name not in the list, is a
 * bug (an assertion). */
export function unregisterRule(name: string): void {
  if (isBuiltInRule(name)) throw internal(`the built-in rule ${name} can't be removed`);
  const at = registry.findIndex((r) => r.name === name);
  if (at < 0) throw internal(`rule ${name} is removed but is not registered`);
  registry.splice(at, 1);
}

export { FilePruning, FilterPushdown, JoinReorder };
