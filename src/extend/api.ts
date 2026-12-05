// The extension API: the one `kostka` object an extension's `install(kostka)` is
// given, and through which it adds what it adds. It is a facade: each member is a hook
// that already exists in the domain (the function registry, the errors, the time
// units), gathered in one place, and `createApi(scope)` builds the object for one
// install, whose `register` goes through that install's scope (extension.ts), so it
// can be removed again.
//
// The object is frozen, all the way down, and `functions.lookup` gives a frozen copy
// of a function, so an extension can't change a built-in or what another extension
// sees. (`errors.ExecutionError` is the domain's own class, shared as it is.)
// `kostka.docs` lists every member with its signature and doc, for the reference
// panel; a test checks that the members and the docs agree.

import { ExecutionError } from "../core/errors.ts";
import { lookupFunction, overloads, strict, type ScalarFunction } from "../core/functions/index.ts";
import { DAY_US } from "../core/types.ts";
import type { ExtensionScope } from "./extension.ts";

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
    name: "errors.ExecutionError",
    signature: "new ExecutionError(message: string)",
    doc: "The error a function throws for a bad value at run time (an unknown unit, a value out of range). The query stops with it, as with a built-in function's error.",
  },
  { name: "time.SECOND_US", signature: "SECOND_US: number", doc: "Microseconds in a second: a timestamp is whole microseconds since 1970-01-01." },
  { name: "time.MINUTE_US", signature: "MINUTE_US: number", doc: "Microseconds in a minute." },
  { name: "time.HOUR_US", signature: "HOUR_US: number", doc: "Microseconds in an hour." },
  { name: "time.DAY_US", signature: "DAY_US: number", doc: "Microseconds in a day. A date is whole days since 1970-01-01." },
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
    errors: { ExecutionError },
    time: { SECOND_US, MINUTE_US: 60 * SECOND_US, HOUR_US: 3600 * SECOND_US, DAY_US },
    docs: API_DOCS.map((d) => ({ ...d })),
  });
}

/** `o`, with it and every plain object and array in it frozen. Functions and classes
 * (the domain's own) are left as they are. */
function deepFreeze<T extends object>(o: T): T {
  for (const v of Object.values(o)) if (typeof v === "object" && v !== null) deepFreeze(v);
  return Object.freeze(o);
}
