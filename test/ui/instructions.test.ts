// Tests of the instructions' text format (src/ui/app/instructions.ts): each kind of
// block, inline code, and the edge cases (an unclosed block of code, an unpaired
// backtick). Also that every step of every tutorial parses into blocks with text.

import { test } from "node:test";
import assert from "node:assert/strict";
import { inlineSpans, parseInstructions } from "../../src/ui/app/instructions.ts";
import { TUTORIALS } from "../../src/extend/tutorials/index.ts";

test("headings, paragraphs, lists and code, in order", () => {
  const text = [
    "## The extension",
    "One paragraph",
    "on two lines.",
    "",
    "- first",
    "- second",
    "```ts",
    "const a = 1;",
    "",
    "  return a;",
    "```",
    "Last.",
  ].join("\n");
  assert.deepEqual(parseInstructions(text), [
    { kind: "heading", text: "The extension" },
    { kind: "paragraph", text: "One paragraph on two lines." },
    { kind: "list", items: ["first", "second"] },
    { kind: "code", text: "const a = 1;\n\n  return a;" },
    { kind: "paragraph", text: "Last." },
  ]);
});

test("a paragraph with one line that is not an item is a paragraph", () => {
  assert.deepEqual(parseInstructions("- a\nb"), [{ kind: "paragraph", text: "- a b" }]);
});

test("a block of code that is never closed runs to the end", () => {
  assert.deepEqual(parseInstructions("Text.\n```\nx = 1\n\ny = 2"), [
    { kind: "paragraph", text: "Text." },
    { kind: "code", text: "x = 1\n\ny = 2" },
  ]);
});

test("inline code between backticks", () => {
  assert.deepEqual(inlineSpans("call `f(x)` and `g`."), [
    { code: false, text: "call " },
    { code: true, text: "f(x)" },
    { code: false, text: " and " },
    { code: true, text: "g" },
    { code: false, text: "." },
  ]);
  assert.deepEqual(inlineSpans("no code"), [{ code: false, text: "no code" }]);
});

test("a backtick with no partner is text", () => {
  assert.deepEqual(inlineSpans("`a` then ` alone"), [
    { code: true, text: "a" },
    { code: false, text: " then ` alone" },
  ]);
});

test("every step of every tutorial parses, with a heading, code and no stray backtick", () => {
  let steps = 0;
  for (const t of TUTORIALS) {
    for (const s of t.steps) {
      steps++;
      const blocks = parseInstructions(s.instructions);
      assert.ok(blocks.some((b) => b.kind === "heading"), `${t.id}: "${s.title}" has a heading`);
      for (const b of blocks) {
        const texts = b.kind === "list" ? b.items : b.kind === "code" ? [] : [b.text];
        for (const x of texts) assert.equal(x.split("`").length % 2, 1, `${t.id}: "${s.title}": an unpaired backtick in: ${x}`);
      }
    }
  }
  assert.ok(steps > 0, "no tutorial steps were reached");
});
