// An extension: a TypeScript module whose default export is `install(kostka)`, and
// what installing it did. `installExtension(source, name)` loads the source
// (load.ts), gives `install` the extension API (api.ts) for one scope, and returns an
// `Extension` whose `uninstall()` removes everything that install registered.
//
// An ExtensionScope records what one install registered, so it can be removed. It is
// a facade over the function registry (core/functions/registry.ts), the rule registry
// (sql/optimizer/rules.ts) and kostka's join strategy registry (reached through
// engines/kostka/engine.ts), and adds no behaviour to them, only these rules:
// - register refuses a name that already exists, built in or from another extension
//   (the function registry itself replaces silently: the built-ins rely on it);
// - its fields are checked, since the extension's types are gone once it is loaded;
//   a rule's `before` must name a built-in rule;
// - the evaluator of every function it registers is wrapped: a KostkaError passes
//   through, anything else becomes an ExtensionError naming the function and the
//   extension's line, so it is not taken for a bug in kostka; a value that is not of
//   the function's type is refused the same way;
// - the `apply` of every rule it registers is wrapped the same way (only a
//   KostkaError passes through), and its result is checked against the contract in
//   sql/optimizer/rule.ts: a `{ plan, changed }` with a plan node, the same output
//   columns (ids, names, order) as the plan it was given, and that plan left as it
//   was (its `explain` is the same before and after). A break is an ExtensionError
//   naming the rule. The wrapped rule carries the extension's name, so `optimize`
//   reports one that never reaches a fixpoint as an ExtensionError too;
// - the `plan`, `build` and `probe` of every join strategy it registers are wrapped
//   the same way, the iterator `probe` returns included (its candidates are checked
//   by the engine, which knows the build side's size); they are given frozen copies
//   of the join's columns, the build rows and the probe row, so a strategy can't
//   change the engine's rows. The wrapped strategy carries the extension's name for
//   the engine's messages;
// - unregister removes only a name this scope registered, and a scope is closed once:
//   anything else is a bug (an assertion).
// If `install` throws, the scope is closed before the error is reported, so a failed
// install leaves nothing registered.

import { ExtensionError, KostkaError, internal, messageOf } from "../core/errors.ts";
// from index.ts, which registers the built-ins first: a scope must see them to refuse
// their names, even before anything else has loaded them
import {
  FUNCTION_CATEGORIES, TypeMismatch, lookupFunction, register, unregister, type BoundFunction, type Evaluator, type ScalarFunction,
} from "../core/functions/index.ts";
import { fitsType, isDataType, type DataType, type Value } from "../core/types.ts";
import { Field } from "../core/expr.ts";
import { joinStrategies, registerJoinStrategy, unregisterJoinStrategy, type JoinInfo, type JoinStrategy } from "../engines/kostka/engine.ts";
import { explain, PlanNode } from "../sql/plan.ts";
import type { Rule } from "../sql/optimizer/rule.ts";
import { BUILT_IN_RULES, allRules, isBuiltInRule, registerRule, unregisterRule } from "../sql/optimizer/rules.ts";
import { createApi } from "./api.ts";
import { loadModule } from "./load.ts";

/** A function, rule or join strategy name an extension may register: as the parser
 * reads a function name, lower case. */
const NAME = /^[a-z_][a-z0-9_]*$/;

/** Where a scope is in its life: functions, rules and join strategies are registered
 * while `install` runs, and all of them are removed when it is closed. */
type ScopeState = "installing" | "installed" | "closed";

/** What one install of an extension registered. */
export class ExtensionScope {
  /** The extension's name, for messages. */
  readonly extension: string;
  readonly #lineOf: (error: unknown) => number | null;
  readonly #names: string[] = [];
  readonly #rules: string[] = [];
  readonly #joins: string[] = [];
  #state: ScopeState = "installing";

  /** `lineOf` finds the extension's line in an error's stack (the loader's). */
  constructor(extension: string, lineOf: (error: unknown) => number | null) {
    this.extension = extension;
    this.#lineOf = lineOf;
  }

  /** The names of the functions registered, in the order they were. */
  get functions(): readonly string[] {
    return [...this.#names];
  }

  /** The names of the rules registered, in the order they were. */
  get rules(): readonly string[] {
    return [...this.#rules];
  }

  /** The names of the join strategies registered, in the order they were. */
  get joins(): readonly string[] {
    return [...this.#joins];
  }

  get state(): ScopeState {
    return this.#state;
  }

  /** Registers `fn`, which comes from the extension's code (untyped once loaded): its
   * fields are checked first. Throws an ExtensionError for a bad function, a name
   * that exists, or a register after `install` returned. */
  register(fn: unknown): void {
    if (this.#state !== "installing") {
      throw new ExtensionError(`${this.extension} registered a function after install returned: register every function while install runs`);
    }
    const checked = this.#check(fn);
    if (lookupFunction(checked.name)) {
      throw new ExtensionError(`${checked.name} is already a function; pick another name or uninstall the extension that added it`);
    }
    register(this.#wrap(checked));
    this.#names.push(checked.name);
  }

  /** Removes `name`, which this scope registered (an assertion). */
  unregister(name: string): void {
    const at = this.#names.indexOf(name);
    if (at < 0) throw internal(`the scope of ${this.extension} unregisters '${name}', which it did not register`);
    unregister(name);
    this.#names.splice(at, 1);
  }

  /** Registers `rule` into the rule registry, just before the built-in rule
   * `options.before` names, or after every built-in rule. Both come from the
   * extension's code (untyped once loaded): their fields are checked first. Throws an
   * ExtensionError for a bad rule, a name that is a rule already, a `before` that is
   * not a built-in rule, or a register after `install` returned. */
  registerRule(rule: unknown, options: unknown): void {
    if (this.#state !== "installing") {
      throw new ExtensionError(`${this.extension} registered a rule after install returned: register every rule while install runs`);
    }
    const bad = (what: string) => new ExtensionError(`${this.extension} registered a rule ${what}`);
    if (typeof rule !== "object" || rule === null) throw bad(`that is not an object: ${String(rule)}`);
    // read, not spread: a rule may be a class's instance, its apply on the prototype
    const name: unknown = Reflect.get(rule, "name"), doc: unknown = Reflect.get(rule, "doc"), apply: unknown = Reflect.get(rule, "apply");
    if (typeof name !== "string" || !NAME.test(name)) {
      throw bad(`named ${JSON.stringify(name)}: a name is lower case letters, digits and _, and does not start with a digit`);
    }
    if (typeof doc !== "string") throw bad(`${name} with no doc: give it a doc string`);
    if (typeof apply !== "function") throw bad(`${name} with no apply: give it apply(plan), which returns { plan, changed }`);
    if (options !== undefined && (typeof options !== "object" || options === null)) {
      throw bad(`${name} whose options are not an object: give { before: "file_pruning" }, or nothing`);
    }
    const { before }: Record<string, unknown> = { ...options };
    if (before !== undefined && (typeof before !== "string" || !isBuiltInRule(before))) {
      const names = BUILT_IN_RULES.map((r) => r.name).join(", ");
      throw bad(`${name} before ${JSON.stringify(before)}, which is not a built-in rule: name one of ${names} (in the order they run), or leave before out to run after all of them`);
    }
    if (allRules().some((r) => r.name === name)) {
      throw new ExtensionError(`${name} is already a rule; pick another name or uninstall the extension that added it`);
    }
    // called on the rule, so an apply that uses `this` works
    const run = (plan: PlanNode): unknown => Reflect.apply(apply, rule, [plan]);
    registerRule(this.#wrapRule(name, doc, run), before ?? null);
    this.#rules.push(name);
  }

  /** Removes the rule `name`, which this scope registered (an assertion). */
  unregisterRule(name: string): void {
    const at = this.#rules.indexOf(name);
    if (at < 0) throw internal(`the scope of ${this.extension} unregisters the rule '${name}', which it did not register`);
    unregisterRule(name);
    this.#rules.splice(at, 1);
  }

  /** Registers `strategy` at the end of kostka's join strategy list. It comes from the
   * extension's code (untyped once loaded): its fields are checked first. Throws an
   * ExtensionError for a bad strategy, a name that is a join strategy already, or a
   * register after `install` returned. */
  registerJoinStrategy(strategy: unknown): void {
    if (this.#state !== "installing") {
      throw new ExtensionError(`${this.extension} registered a join strategy after install returned: register every join strategy while install runs`);
    }
    const bad = (what: string) => new ExtensionError(`${this.extension} registered a join strategy ${what}`);
    if (typeof strategy !== "object" || strategy === null) throw bad(`that is not an object: ${String(strategy)}`);
    // read, not spread: a strategy may be a class's instance, its methods on the prototype
    const field = (key: string): unknown => Reflect.get(strategy, key);
    const name = field("name"), doc = field("doc");
    if (typeof name !== "string" || !NAME.test(name)) {
      throw bad(`named ${JSON.stringify(name)}: a name is lower case letters, digits and _, and does not start with a digit`);
    }
    if (typeof doc !== "string") throw bad(`${name} with no doc: give it a doc string`);
    // each method, called on the strategy, so methods that use `this` work
    const method = (key: keyof StrategyMethods, what: string): ((args: unknown[]) => unknown) => {
      const fn = field(key);
      if (typeof fn !== "function") throw bad(`${name} with no ${key}: give it ${what}`);
      return (args) => Reflect.apply(fn, strategy, args);
    };
    const methods: StrategyMethods = {
      plan: method("plan", "plan(join), which returns a plan or null"),
      build: method("build", "build(rows, plan), which returns an index"),
      probe: method("probe", "probe(index, row, plan), which returns the positions of the rows that may match"),
    };
    if (joinStrategies().some((s) => s.name === name)) {
      throw new ExtensionError(`${name} is already a join strategy; pick another name or uninstall the extension that added it`);
    }
    registerJoinStrategy(this.#wrapStrategy(name, doc, methods));
    this.#joins.push(name);
  }

  /** Removes the join strategy `name`, which this scope registered (an assertion). */
  unregisterJoinStrategy(name: string): void {
    const at = this.#joins.indexOf(name);
    if (at < 0) throw internal(`the scope of ${this.extension} unregisters the join strategy '${name}', which it did not register`);
    unregisterJoinStrategy(name);
    this.#joins.splice(at, 1);
  }

  /** `install` returned: no more functions, rules or join strategies may be
   * registered. */
  installed(): void {
    if (this.#state !== "installing") throw internal(`the scope of ${this.extension} is ${this.#state}, not installing`);
    this.#state = "installed";
  }

  /** Removes every join strategy, rule and function this scope registered, newest
   * first. Closing a scope twice is a bug (an assertion). */
  close(): void {
    if (this.#state === "closed") throw internal(`the scope of ${this.extension} is closed twice`);
    for (const name of [...this.#joins].reverse()) this.unregisterJoinStrategy(name);
    for (const name of [...this.#rules].reverse()) this.unregisterRule(name);
    for (const name of [...this.#names].reverse()) this.unregister(name);
    this.#state = "closed";
    const left = [...this.#joins, ...this.#rules, ...this.#names];
    if (left.length !== 0) throw internal(`the scope of ${this.extension} closed with ${left.join(", ")} still registered`);
  }

  /** The extension's rule, with `apply` wrapped so that every break of the Rule
   * contract (sql/optimizer/rule.ts) is an ExtensionError that names the rule. */
  #wrapRule(name: string, doc: string, apply: (plan: PlanNode) => unknown): Rule {
    const extension = this.extension;
    const bad = (what: string) => new ExtensionError(`rule ${name} (extension ${extension}) ${what}`);
    return {
      name, doc, extension,
      apply: (plan) => {
        const given = explain(plan);
        let out: unknown;
        try {
          out = apply(plan);
        } catch (e) {
          if (e instanceof KostkaError) throw e;
          throw this.#blame(`rule ${name}`, e);
        }
        if (explain(plan) !== given) {
          throw bad("changed the plan it was given: never change a node, build new ones (kostka.plan.filter, kostka.plan.rewritePlan)");
        }
        if (typeof out !== "object" || out === null) throw bad(`returned ${String(out)}: return { plan, changed }`);
        const { plan: next, changed }: Record<string, unknown> = { ...out };
        if (!(next instanceof PlanNode) || typeof changed !== "boolean") {
          throw bad("returned no { plan, changed } with a plan node: return the plan it was given or a new one, and whether it changed anything");
        }
        const columns = (p: PlanNode) => p.schema.map((f) => `${f.name}#${f.id}`).join(", ");
        if (columns(next) !== columns(plan)) {
          throw bad(`returned a plan whose output columns are [${columns(next)}], not [${columns(plan)}] as in the plan it was given: a rule keeps the output columns (ids, names and order)`);
        }
        return { plan: next, changed };
      },
    };
  }

  /** The extension's join strategy, its methods wrapped so that anything but a
   * KostkaError they throw is an ExtensionError that names the strategy, and given
   * frozen copies of what the engine passes them. `methods` call the extension's own. */
  #wrapStrategy(name: string, doc: string, methods: StrategyMethods): JoinStrategy {
    const guard = <T>(method: string, run: () => T): T => {
      try {
        return run();
      } catch (e) {
        if (e instanceof KostkaError) throw e;
        throw this.#blame(`${method} of join strategy ${name}`, e);
      }
    };
    const bad = (what: string) => new ExtensionError(`probe of join strategy ${name} (extension ${this.extension}) ${what}`);
    const frozenRow = (row: readonly Value[]): readonly Value[] => Object.freeze([...row]);
    const frozenFields = (fields: readonly Field[]): readonly Field[] =>
      Object.freeze(fields.map((f) => Object.freeze(new Field(f.qualifier, f.name, f.id, f.type))));
    return {
      name, doc, extension: this.extension,
      plan: (join: JoinInfo) => {
        const copy: JoinInfo = Object.freeze({ ...join, left: frozenFields(join.left), right: frozenFields(join.right) });
        return guard("plan", () => methods.plan([copy]));
      },
      build: (rows, plan) => {
        const copy = Object.freeze(rows.map(frozenRow));
        return guard("build", () => methods.build([copy, plan]));
      },
      probe: (index, row, plan) => {
        const iterator = guard("probe", () => {
          const out = methods.probe([index, frozenRow(row), plan]);
          const iterate: unknown = typeof out === "object" && out !== null ? Reflect.get(out, Symbol.iterator) : undefined;
          if (typeof iterate !== "function") throw bad(`returned ${String(out)}: return an array or another iterable of positions`);
          const it: unknown = Reflect.apply(iterate, out, []);
          const next: unknown = typeof it === "object" && it !== null ? Reflect.get(it, "next") : undefined;
          if (typeof next !== "function") throw bad("returned an iterable whose iterator has no next(): return an array");
          return () => Reflect.apply(next, it, []);
        });
        // a generator's body runs as the engine takes its values: each step is guarded
        const next = (): IteratorResult<number> => guard("probe", () => {
          const step: unknown = iterator();
          if (typeof step !== "object" || step === null) throw bad(`returned an iterator whose next() gave ${String(step)}, not { value, done }`);
          if (Reflect.get(step, "done") === true) return { done: true, value: undefined };
          const value: unknown = Reflect.get(step, "value");
          // the engine checks the rest: a whole number in range, given once
          if (typeof value !== "number") throw bad(`gave the candidate ${typeof value === "string" ? JSON.stringify(value) : String(value)}, which is not a number: give positions in the build rows`);
          return { done: false, value };
        });
        return { [Symbol.iterator]: () => ({ next }) };
      },
    };
  }

  /** `fn` as a ScalarFunction, or an ExtensionError saying what is wrong with it. */
  #check(fn: unknown): ScalarFunction {
    const bad = (what: string) => new ExtensionError(`${this.extension} registered a function ${what}`);
    if (typeof fn !== "object" || fn === null) throw bad(`that is not an object: ${String(fn)}`);
    const f: Record<string, unknown> = { ...fn };
    const { name, category, doc, signature, resolve, format } = f;
    if (typeof name !== "string" || !NAME.test(name)) {
      throw bad(`named ${JSON.stringify(name)}: a name is lower case letters, digits and _, and does not start with a digit`);
    }
    if (typeof category !== "string" || !isCategory(category)) throw bad(`${name} of category ${JSON.stringify(category)}: use one of ${FUNCTION_CATEGORIES.join(", ")}`);
    if (typeof doc !== "string") throw bad(`${name} with no doc: give it a doc string`);
    if (signature !== undefined && typeof signature !== "string") throw bad(`${name} whose signature is not a string`);
    if (typeof resolve !== "function") throw bad(`${name} with no resolve: build one with kostka.functions.overloads`);
    if (format !== undefined && typeof format !== "function") throw bad(`${name} whose format is not a function`);
    if (f["operator"] !== undefined) throw bad(`${name} as an operator: an extension adds functions only`);
    return {
      name, category, doc, ...(signature === undefined ? {} : { signature }),
      resolve: (types) => {
        const bound: unknown = resolve(types);
        return this.#checkBound(name, bound);
      },
      ...(format === undefined ? {} : { format: (args: readonly string[]) => String(format(args)) }),
    };
  }

  /** What `resolve` of the extension's function `fn` returned, as a BoundFunction. */
  #checkBound(fn: string, bound: unknown): BoundFunction {
    const bad = new ExtensionError(`${fn} of ${this.extension}: resolve must return { type, argTypes, compile }; build it with kostka.functions.overloads`);
    if (typeof bound !== "object" || bound === null) throw bad;
    const fields: Record<string, unknown> = { ...bound };
    const { type, argTypes, compile } = fields;
    if (typeof type !== "string" || !isDataType(type) || !Array.isArray(argTypes) || typeof compile !== "function") throw bad;
    const args: DataType[] = [];
    for (const t of argTypes) {
      if (typeof t !== "string" || !isDataType(t)) throw bad;
      args.push(t);
    }
    return {
      type, argTypes: args,
      compile: (evaluators) => {
        const evaluate: unknown = compile(evaluators);
        if (typeof evaluate !== "function") throw new ExtensionError(`${fn} of ${this.extension}: compile must return a function of a row`);
        return (row) => {
          const v: unknown = evaluate(row);
          if (!fitsType(v, type)) throw new ExtensionError(`${fn} of ${this.extension} returned ${String(v)}, which is not a value of its type ${type}`);
          return v;
        };
      },
    };
  }

  /** `fn` with every error from its code, but a KostkaError or a TypeMismatch, turned
   * into an ExtensionError that names it. */
  #wrap(fn: ScalarFunction): ScalarFunction {
    const guard = <T>(run: () => T): T => {
      try {
        return run();
      } catch (e) {
        throw this.#failure(fn.name, e);
      }
    };
    const resolve = (types: readonly DataType[]): BoundFunction => {
      const bound = guard(() => fn.resolve(types));
      const compile = (args: readonly Evaluator[]): Evaluator => {
        const evaluate = guard(() => bound.compile(args));
        return (row) => guard(() => evaluate(row));
      };
      return { type: bound.type, argTypes: bound.argTypes, compile };
    };
    return { ...fn, resolve };
  }

  /** The error a query stops with when `fn` threw `e`. */
  #failure(fn: string, e: unknown): unknown {
    if (e instanceof KostkaError || e instanceof TypeMismatch) return e;
    return this.#blame(fn, e);
  }

  /** An ExtensionError saying that `what` (a function, a rule) failed with `e`, with
   * the extension's line where `e`'s stack has one. */
  #blame(what: string, e: unknown): ExtensionError {
    const line = this.#lineOf(e);
    const where = line === null ? `extension ${this.extension}` : `extension ${this.extension}, line ${line}`;
    return new ExtensionError(`${what} (${where}) failed: ${messageOf(e)}`, { cause: e, line });
  }
}

/** A join strategy's methods, as the extension wrote them, each called with its
 * arguments on the strategy. */
interface StrategyMethods {
  readonly plan: (args: unknown[]) => unknown;
  readonly build: (args: unknown[]) => unknown;
  readonly probe: (args: unknown[]) => unknown;
}

function isCategory(s: string): s is ScalarFunction["category"] {
  return FUNCTION_CATEGORIES.some((c) => c === s);
}

/** An installed extension. */
export interface Extension {
  readonly name: string;
  /** The functions it registered. */
  readonly functions: readonly string[];
  /** The rules it registered. */
  readonly rules: readonly string[];
  /** The join strategies it registered. */
  readonly joins: readonly string[];
  /** Removes everything it registered. Uninstalling twice is a bug (an assertion). */
  uninstall(): void;
}

/** Loads `source` and runs its `install(kostka)`. Throws an ExtensionError when it
 * can't be loaded, has no `install`, or `install` fails: then nothing it registered
 * stays registered. */
export async function installExtension(source: string, name: string): Promise<Extension> {
  const loaded = await loadModule(source, name);
  const install = loaded.exports["default"];
  if (typeof install !== "function") {
    throw new ExtensionError(`${name} has no install: its default export must be a function, export default function install(kostka) { … }`);
  }
  const scope = new ExtensionScope(name, loaded.lineOf);
  try {
    await install(createApi(scope));
  } catch (e) {
    scope.close();
    if (e instanceof ExtensionError) throw e;
    const line = loaded.lineOf(e);
    throw new ExtensionError(`${name}: install failed${line === null ? "" : ` at line ${line}`}: ${messageOf(e)}`, { cause: e, line });
  }
  scope.installed();
  return {
    name,
    functions: scope.functions,
    rules: scope.rules,
    joins: scope.joins,
    uninstall: () => scope.close(),
  };
}
