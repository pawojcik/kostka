// The extension API: every member of the `kostka` object is in `kostka.docs`, and
// every doc is a member; the object is frozen all the way down; register goes through
// the install's scope.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExecutionError } from "../../src/core/errors.ts";
import { lookupFunction, overloads, strict } from "../../src/core/functions/registry.ts";
import { DAY_US } from "../../src/core/types.ts";
import { createApi } from "../../src/extend/api.ts";
import { ExtensionScope } from "../../src/extend/extension.ts";

/** The paths of the leaves of `o` ("functions.register"), leaving out `docs`. */
function members(o: object, prefix = ""): string[] {
  return Object.entries(o).flatMap(([k, v]) => {
    if (prefix === "" && k === "docs") return [];
    const path = prefix + k;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? members(v, `${path}.`) : [path];
  });
}

test("every member is in kostka.docs, and every doc is a member", () => {
  const kostka = createApi(new ExtensionScope("docs", () => null));
  const listed = kostka.docs.map((d) => d.name);
  assert.deepEqual([...members(kostka)].sort(), [...listed].sort());
  assert.equal(new Set(listed).size, listed.length, "each member once");
  for (const d of kostka.docs) assert.ok(d.signature.length > 0 && d.doc.length > 0, `${d.name} has a signature and a doc`);
  // the check sees a member left out of the docs
  assert.ok(members({ functions: { register: 1, extra: 2 } }).includes("functions.extra"));
});

test("the members are the domain's hooks and units", () => {
  const kostka = createApi(new ExtensionScope("units", () => null));
  assert.equal(kostka.functions.overloads, overloads);
  assert.equal(kostka.functions.strict, strict);
  const copy = kostka.functions.lookup("upper");
  const upper = lookupFunction("upper");
  assert.ok(copy && upper);
  assert.notEqual(copy, upper, "a copy, not the registry's object");
  assert.deepEqual([copy.name, copy.resolve], [upper.name, upper.resolve]);
  assert.equal(kostka.functions.lookup("no_such_function"), undefined);
  assert.equal(kostka.errors.ExecutionError, ExecutionError);
  assert.deepEqual(kostka.time, { SECOND_US: 1e6, MINUTE_US: 6e7, HOUR_US: 3.6e9, DAY_US });
});

test("the object is frozen: assigning to a member throws (a module is strict mode)", () => {
  const kostka = createApi(new ExtensionScope("frozen", () => null));
  const doc = kostka.docs[0];
  const upper = kostka.functions.lookup("upper");
  assert.ok(doc && upper);
  const writes: [object, string][] = [
    [kostka, "functions"], [kostka, "docs"], [kostka, "added"], [kostka.functions, "register"], [kostka.errors, "ExecutionError"],
    [kostka.time, "DAY_US"], [doc, "doc"], [upper, "resolve"], [kostka, "rules"], [kostka.rules, "register"],
    [kostka.expr, "call"], [kostka.expr, "Literal"], [kostka.plan, "filter"], [kostka.plan, "Scan"], [kostka, "joins"], [kostka.joins, "register"],
  ];
  for (const [o, key] of writes) {
    // the cast is the point: an extension's code, its types stripped, can try this
    const loose = o as Record<string, unknown>;
    assert.throws(() => {
      loose[key] = null;
    }, TypeError, `${key} can't be set`);
  }
  assert.ok(Object.isFrozen(kostka.docs), "nor the list of docs changed");
  assert.equal(kostka.time.DAY_US, DAY_US);
  assert.equal(lookupFunction("upper")?.resolve, upper.resolve, "the built-in is untouched");
});

test("register goes into the install's scope", () => {
  const scope = new ExtensionScope("api", () => null);
  const kostka = createApi(scope);
  kostka.functions.register({ name: "api_one", category: "math", doc: "one", resolve: overloads([{ args: [], returns: "int", impl: () => 1 }]) });
  assert.deepEqual(scope.functions, ["api_one"]);
  // this file loads no Database: extend/ registers the built-ins itself, so it sees them
  assert.throws(() => kostka.functions.register({ name: "upper", category: "string", doc: "", resolve: overloads([]) }), /^ExtensionError: upper is already a function/);
  scope.close();
  assert.equal(lookupFunction("api_one"), undefined);
});
