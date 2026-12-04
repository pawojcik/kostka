// Extensions: installing one adds its functions to queries on both engines, and
// uninstalling it removes them; a name that exists is refused and leaves nothing
// behind; an install that throws is undone and reports its line; an extension's
// function that fails in a query stops it with an ExtensionError that names the
// function and the line, and an ExecutionError it throws passes through. Also the
// scope's own rules, without the loader: what it refuses, and its assertions.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AnalysisError, ExecutionError, ExtensionError } from "../../src/core/errors.ts";
import { lookupFunction, overloads, type ScalarFunction } from "../../src/core/functions/registry.ts";
import { ExtensionScope, installExtension } from "../../src/extend/extension.ts";
import { rows, tables } from "../helpers/db.ts";

const ENGINES = ["kostka", "spark"] as const;

const db = await tables({ t: { columns: [["x", "int"]], rows: [[1], [2], [3], [null]] } }, 2);

/** Source registering `twice(int) → int`; it throws `throw` (a JS expression) on 3. */
const twice = (onThree = "x * 2") => `import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  kostka.functions.register({
    name: "twice", category: "math", doc: "x times two",
    resolve: kostka.functions.overloads([{ args: ["int"], returns: "int", impl: (x: number) => {
      if (x === 3) return ${onThree};
      return x * 2;
    } }]),
  });
}
`;

describe("an installed extension's function", () => {
  test("works in queries on both engines, and is unknown after uninstall", async () => {
    const ext = await installExtension(twice(), "twice");
    assert.deepEqual(ext.functions, ["twice"]);
    for (const engine of ENGINES) {
      assert.deepEqual(await rows(db, "select twice(x) from t order by x", { engine }), [[null], [2], [4], [6]], engine);
    }
    ext.uninstall();
    assert.equal(lookupFunction("twice"), undefined);
    for (const engine of ENGINES) {
      await assert.rejects(db.query("select twice(x) from t", { engine }), (e) => e instanceof AnalysisError && /unknown function 'twice'/.test(e.message));
    }
  });

  test("that throws a TypeError stops the query with an ExtensionError naming it and its line, on both engines", async () => {
    // line 7 of the source: `if (x === 3) return ...`
    const ext = await installExtension(twice("(null as unknown as { y: number }).y"), "broken");
    try {
      for (const engine of ENGINES) {
        await assert.rejects(db.query("select twice(x) from t", { engine }), (e) => {
          assert.ok(e instanceof ExtensionError, `${engine}: ${String(e)}`);
          assert.match(e.message, /twice \(extension broken, line 7\) failed: Cannot read properties of null/);
          assert.equal(e.line, 7);
          return true;
        });
      }
    } finally {
      ext.uninstall();
    }
  });

  test("that throws an ExecutionError stops the query with that error, not an ExtensionError", async () => {
    const ext = await installExtension(twice(`(() => { throw new kostka.errors.ExecutionError("three is not allowed"); })()`), "strict");
    try {
      for (const engine of ENGINES) {
        await assert.rejects(db.query("select twice(x) from t", { engine }), (e) => {
          assert.ok(e instanceof ExecutionError && !(e instanceof ExtensionError), `${engine}: ${String(e)}`);
          assert.match(e.message, /three is not allowed/);
          // kostka throws the function's own error; the Spark-style driver wraps every
          // task's error in its own message, as for a built-in function's error
          if (engine === "kostka") assert.equal(e.message, "three is not allowed");
          else assert.ok(e.cause instanceof ExecutionError && e.cause.message === "three is not allowed");
          return true;
        });
      }
    } finally {
      ext.uninstall();
    }
  });
});

describe("installing", () => {
  test("a name that exists fails with an ExtensionError naming it, and leaves none of the extension's functions", async () => {
    const source = `export default function install(kostka) {
  kostka.functions.register({ name: "first_one", category: "math", doc: "", resolve: kostka.functions.overloads([{ args: [], returns: "int", impl: () => 1 }]) });
  kostka.functions.register({ name: "upper", category: "string", doc: "", resolve: kostka.functions.overloads([{ args: ["string"], returns: "string", impl: (s) => s }]) });
}`;
    const upper = lookupFunction("upper");
    await assert.rejects(installExtension(source, "clash"), (e) => e instanceof ExtensionError && /^upper is already a function; pick another name/.test(e.message));
    assert.equal(lookupFunction("first_one"), undefined, "the function registered before the clash is gone");
    assert.equal(lookupFunction("upper"), upper, "the built-in is untouched");
  });

  test("an install that throws after registering is undone, and the error names its line", async () => {
    const source = `export default function install(kostka) {
  kostka.functions.register({ name: "half_done", category: "math", doc: "", resolve: kostka.functions.overloads([{ args: [], returns: "int", impl: () => 1 }]) });
  const units: string[] = undefined as never;
  units.push("day");
}`;
    await assert.rejects(installExtension(source, "half"), (e) => {
      assert.ok(e instanceof ExtensionError);
      assert.match(e.message, /^half: install failed at line 4: Cannot read properties of undefined/);
      assert.equal(e.line, 4);
      return true;
    });
    assert.equal(lookupFunction("half_done"), undefined);
  });

  test("an install that returns a promise is awaited, and one that rejects is undone", async () => {
    const source = (fail: boolean) => `export default async function install(kostka) {
  await Promise.resolve();
  kostka.functions.register({ name: "later", category: "math", doc: "", resolve: kostka.functions.overloads([{ args: [], returns: "int", impl: () => 7 }]) });
  ${fail ? `throw new Error("no");` : ""}
}`;
    const ext = await installExtension(source(false), "async");
    assert.deepEqual(await rows(db, "select later() from t limit 1"), [[7]]);
    ext.uninstall();
    await assert.rejects(installExtension(source(true), "async"), (e) => e instanceof ExtensionError && /line 4: no$/.test(e.message));
    assert.equal(lookupFunction("later"), undefined);
  });

  test("a default export that is not a function says install is missing", async () => {
    for (const source of ["export const x = 1;", "export default 42;"]) {
      await assert.rejects(installExtension(source, "none"), (e) => e instanceof ExtensionError && /^none has no install: its default export must be a function/.test(e.message));
    }
  });
});

/** The registered function `name`, which the test registered just before. */
function registered(name: string): ScalarFunction {
  const f = lookupFunction(name);
  assert.ok(f, `${name} is registered`);
  return f;
}

/** A scope whose stack has no extension lines. */
const scope = (name = "unit") => new ExtensionScope(name, () => null);
const fn = (name: string, impl: (x: number) => unknown) => ({
  name, category: "math", doc: "d", resolve: overloads([{ args: ["int"], returns: "int", impl: (x) => impl(x as number) as number }]),
});

describe("ExtensionScope", () => {
  test("registers, and close removes what it registered, newest first", () => {
    const s = scope();
    s.register(fn("scope_a", (x) => x));
    s.register(fn("scope_b", (x) => x));
    assert.deepEqual(s.functions, ["scope_a", "scope_b"]);
    assert.equal(s.state, "installing");
    s.installed();
    assert.equal(s.state, "installed");
    s.close();
    assert.equal(s.state, "closed");
    assert.deepEqual(s.functions, []);
    assert.equal(lookupFunction("scope_a"), undefined);
    assert.equal(lookupFunction("scope_b"), undefined);
  });

  test("unregister of a name it did not register fails an assertion", () => {
    const s = scope();
    s.register(fn("scope_c", (x) => x));
    assert.throws(() => s.unregister("upper"), /internal error: the scope of unit unregisters 'upper', which it did not register/);
    assert.ok(lookupFunction("upper"), "the built-in stays");
    s.unregister("scope_c");
    assert.equal(lookupFunction("scope_c"), undefined);
    assert.throws(() => s.unregister("scope_c"), /internal error/, "nor twice");
    s.close();
  });

  test("closing twice (uninstalling twice) fails an assertion", async () => {
    const s = scope();
    s.close();
    assert.throws(() => s.close(), /internal error: the scope of unit is closed twice/);
    const ext = await installExtension(twice(), "twice");
    ext.uninstall();
    assert.throws(() => ext.uninstall(), /internal error: the scope of twice is closed twice/);
  });

  test("installed is called once, while installing", () => {
    const s = scope();
    s.installed();
    assert.throws(() => s.installed(), /internal error: the scope of unit is installed, not installing/);
    s.close();
  });

  test("refuses a register once install returned, or once closed", () => {
    for (const end of [(s: ExtensionScope) => s.installed(), (s: ExtensionScope) => s.close()]) {
      const s = scope();
      end(s);
      assert.throws(() => s.register(fn("scope_late", (x) => x)), (e) => e instanceof ExtensionError && /after install returned/.test(e.message));
      assert.equal(lookupFunction("scope_late"), undefined);
    }
  });

  test("refuses a function with a bad field, saying which", () => {
    const good = fn("scope_ok", (x) => x);
    const cases: [unknown, RegExp][] = [
      [null, /not an object/],
      [{ ...good, name: "Upper_Case" }, /named "Upper_Case": a name is lower case/],
      [{ ...good, name: "9lives" }, /named "9lives"/],
      [{ ...good, category: "time" }, /of category "time": use one of arithmetic/],
      [{ ...good, doc: undefined }, /with no doc/],
      [{ ...good, signature: 3 }, /signature is not a string/],
      [{ ...good, resolve: undefined }, /with no resolve/],
      [{ ...good, format: "x" }, /format is not a function/],
      [{ ...good, operator: true }, /as an operator/],
    ];
    const s = scope();
    for (const [f, message] of cases) assert.throws(() => s.register(f), (e) => e instanceof ExtensionError && message.test(e.message), String(message));
    assert.deepEqual(s.functions, []);
    s.close();
  });

  test("wraps the function's errors: a KostkaError passes, anything else names the function and its line", () => {
    const s = new ExtensionScope("lines", (e) => (e instanceof RangeError ? 12 : null));
    s.register(fn("scope_err", (x) => {
      if (x === 1) throw new RangeError("too big");
      if (x === 2) throw new TypeError("no line");
      if (x === 3) throw new ExecutionError("bad value");
      if (x === 4) return 1.5;
      if (x === 5) return "five";
      return x;
    }));
    const evaluate = registered("scope_err").resolve(["int"]).compile([(row) => row[0] ?? null]);
    assert.throws(() => evaluate([1]), (e) => e instanceof ExtensionError && e.message === "scope_err (extension lines, line 12) failed: too big" && e.line === 12 && e.cause instanceof RangeError);
    assert.throws(() => evaluate([2]), (e) => e instanceof ExtensionError && e.message === "scope_err (extension lines) failed: no line" && e.line === null);
    assert.throws(() => evaluate([3]), (e) => e instanceof ExecutionError && !(e instanceof ExtensionError) && e.message === "bad value");
    assert.throws(() => evaluate([4]), (e) => e instanceof ExtensionError && /returned 1.5, which is not a value of its type int/.test(e.message));
    assert.throws(() => evaluate([5]), /returned five, which is not a value of its type int/);
    assert.equal(evaluate([6]), 6);
    assert.equal(evaluate([null]), null);
    s.close();
  });

  test("a TypeMismatch from resolve passes through, so the analyzer reports the call", async () => {
    const s = scope();
    s.register(fn("scope_types", (x) => x));
    await assert.rejects(db.query("select scope_types('a') from t"), (e) => e instanceof AnalysisError && /expects \(int\), got \(string\)/.test(e.message));
    s.close();
  });

  test("checks what resolve and compile return", () => {
    const s = scope();
    const bad = (name: string, resolve: unknown) => ({ name, category: "math", doc: "", resolve });
    s.register(bad("scope_r1", () => null));
    s.register(bad("scope_r2", () => ({ type: "decimal", argTypes: [], compile: () => () => 1 })));
    s.register(bad("scope_r3", () => ({ type: "int", argTypes: ["int", 4], compile: () => () => 1 })));
    s.register(bad("scope_r4", () => ({ type: "int", argTypes: [], compile: () => 1 })));
    s.register(bad("scope_r5", () => ({ type: "int", argTypes: [], compile: 1 })));
    for (const n of ["scope_r1", "scope_r2", "scope_r3", "scope_r5"]) {
      assert.throws(() => registered(n).resolve([]), (e) => e instanceof ExtensionError && /resolve must return \{ type, argTypes, compile \}/.test(e.message), n);
    }
    assert.throws(() => registered("scope_r4").resolve([]).compile([]), /compile must return a function of a row/);
    s.close();
  });
});
