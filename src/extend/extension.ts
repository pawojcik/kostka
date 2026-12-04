// An extension: a TypeScript module whose default export is `install(kostka)`, and
// what installing it did. `installExtension(source, name)` loads the source
// (load.ts), gives `install` the extension API (api.ts) for one scope, and returns an
// `Extension` whose `uninstall()` removes everything that install registered.
//
// An ExtensionScope records what one install registered, so it can be removed. It is
// a facade over the function registry (core/functions/registry.ts) and adds no
// behaviour to it, only these rules:
// - register refuses a name that already exists, built in or from another extension
//   (the registry itself replaces silently: the built-ins rely on it);
// - its fields are checked, since the extension's types are gone once it is loaded;
// - the evaluator of every function it registers is wrapped: a KostkaError passes
//   through, anything else becomes an ExtensionError naming the function and the
//   extension's line, so it is not taken for a bug in kostka; a value that is not of
//   the function's type is refused the same way;
// - unregister removes only a name this scope registered, and a scope is closed once:
//   anything else is a bug (an assertion).
// If `install` throws, the scope is closed before the error is reported, so a failed
// install leaves nothing registered.

import { ExtensionError, KostkaError, internal } from "../core/errors.ts";
// from index.ts, which registers the built-ins first: a scope must see them to refuse
// their names, even before anything else has loaded them
import {
  FUNCTION_CATEGORIES, TypeMismatch, lookupFunction, register, unregister, type BoundFunction, type Evaluator, type ScalarFunction,
} from "../core/functions/index.ts";
import { COLUMN_TYPES, type DataType, type Value } from "../core/types.ts";
import { createApi } from "./api.ts";
import { loadModule, messageOf } from "./load.ts";

/** A function name an extension may register: as the parser reads one, lower case. */
const FUNCTION_NAME = /^[a-z_][a-z0-9_]*$/;

/** Where a scope is in its life: functions are registered while `install` runs, and
 * all of them are removed when it is closed. */
type ScopeState = "installing" | "installed" | "closed";

/** What one install of an extension registered. */
export class ExtensionScope {
  /** The extension's name, for messages. */
  readonly extension: string;
  readonly #lineOf: (error: unknown) => number | null;
  readonly #names: string[] = [];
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

  /** `install` returned: no more functions may be registered. */
  installed(): void {
    if (this.#state !== "installing") throw internal(`the scope of ${this.extension} is ${this.#state}, not installing`);
    this.#state = "installed";
  }

  /** Removes every function this scope registered, newest first. Closing a scope
   * twice is a bug (an assertion). */
  close(): void {
    if (this.#state === "closed") throw internal(`the scope of ${this.extension} is closed twice`);
    for (const name of [...this.#names].reverse()) this.unregister(name);
    this.#state = "closed";
    if (this.#names.length !== 0) throw internal(`the scope of ${this.extension} closed with ${this.#names.join(", ")} still registered`);
  }

  /** `fn` as a ScalarFunction, or an ExtensionError saying what is wrong with it. */
  #check(fn: unknown): ScalarFunction {
    const bad = (what: string) => new ExtensionError(`${this.extension} registered a function ${what}`);
    if (typeof fn !== "object" || fn === null) throw bad(`that is not an object: ${String(fn)}`);
    const f: Record<string, unknown> = { ...fn };
    const { name, category, doc, signature, resolve, format } = f;
    if (typeof name !== "string" || !FUNCTION_NAME.test(name)) {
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
    const line = this.#lineOf(e);
    const where = line === null ? `extension ${this.extension}` : `extension ${this.extension}, line ${line}`;
    return new ExtensionError(`${fn} (${where}) failed: ${messageOf(e)}`, { cause: e, line });
  }
}

function isCategory(s: string): s is ScalarFunction["category"] {
  return FUNCTION_CATEGORIES.some((c) => c === s);
}

function isDataType(s: string): s is DataType {
  return s === "null" || COLUMN_TYPES.some((c) => c === s);
}

/** Whether `v` is a value of type `t` (core/types.ts says what each type holds). */
function fitsType(v: unknown, t: DataType): v is Value {
  if (v === null) return true;
  switch (t) {
    case "int": case "date": case "timestamp": return Number.isSafeInteger(v);
    case "float": return typeof v === "number" && Number.isFinite(v);
    case "string": return typeof v === "string";
    case "bool": return typeof v === "boolean";
    case "null": return false;
    default: {
      const never: never = t;
      throw internal(`unknown type ${String(never)}`);
    }
  }
}

/** An installed extension. */
export interface Extension {
  readonly name: string;
  /** The functions it registered. */
  readonly functions: readonly string[];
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
    uninstall: () => scope.close(),
  };
}
