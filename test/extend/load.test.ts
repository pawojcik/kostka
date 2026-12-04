// The loader: types are stripped and every line stays where it was; a syntax error
// names its line and column; source over 64 KB is refused before it is loaded; the
// same source loaded twice is two modules; lineOf finds the extension's line in a
// stack, and only there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExtensionError } from "../../src/core/errors.ts";
import { MAX_SOURCE_BYTES, loadModule } from "../../src/extend/load.ts";

test("types are stripped, and lines keep their numbers", async () => {
  const source = `interface Point { x: number }
type Id = string;

export function fails(p: Point): number {
  throw new Error("at line 5");
}
export const id: Id = "a";
`;
  const m = await loadModule(source, "points");
  assert.equal(m.exports["id"], "a");
  const fails = m.exports["fails"];
  assert.equal(typeof fails, "function");
  let thrown: unknown = null;
  try {
    if (typeof fails === "function") fails({ x: 1 });
  } catch (e) {
    thrown = e;
  }
  assert.equal(m.lineOf(thrown), 5);
  assert.equal(m.lineOf(new Error("not from the extension")), null);
  assert.equal(m.lineOf("a string"), null);
});

test("a syntax error names its line and column", async () => {
  const source = `export default function install(kostka) {
  const x = ;
}`;
  await assert.rejects(loadModule(source, "typo"), (e) => {
    assert.ok(e instanceof ExtensionError);
    assert.match(e.message, /^typo does not parse: line 2, column \d+: Unexpected token/);
    assert.equal(e.line, 2);
    assert.equal(typeof e.column, "number");
    return true;
  });
});

test("an error in the module's top-level code names its line", async () => {
  await assert.rejects(loadModule(`const a = 1;\nnull.x;\nexport default function install() {}`, "top"), (e) => {
    assert.ok(e instanceof ExtensionError);
    assert.match(e.message, /^top could not be loaded \(line 2\): Cannot read properties of null/);
    return true;
  });
});

test("source over 64 KB is refused before it is loaded", async () => {
  const fits = `export const a = 1;\n${"/".repeat(MAX_SOURCE_BYTES - 20)}\n`;
  assert.equal(new TextEncoder().encode(fits).length, MAX_SOURCE_BYTES);
  assert.equal((await loadModule(fits, "fits")).exports["a"], 1);
  // one byte more, and a syntax error that loading would report: the size is said first
  await assert.rejects(loadModule(`${fits}(`, "long"), (e) => e instanceof ExtensionError && e.message === `long is ${MAX_SOURCE_BYTES + 1} bytes long, more than the ${MAX_SOURCE_BYTES} an extension may have: make it shorter`);
  // bytes, not characters: "ł" is 2 bytes of UTF-8
  await assert.rejects(loadModule(`// ${"ł".repeat(MAX_SOURCE_BYTES / 2)}`, "wide"), /more than the 65536/);
});

test("the same source loaded twice is two modules", async () => {
  const source = "export const box = { n: 0 };";
  const a = await loadModule(source, "same");
  const b = await loadModule(source, "same");
  assert.notEqual(a.exports["box"], b.exports["box"]);
});
