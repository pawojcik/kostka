// The check behind `npm run lint:prose` (tools/prose-width.ts): which changed lines of
// prose are longer than their file's width. It gives `changedLines` and `longLines`
// diffs and texts made here, with no git and no file.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { changedLines, COMMENT_COLUMNS, describeLongLines, longLines, MARKDOWN_COLUMNS, widthOf } from "../../tools/prose-width.ts";

/** A line of prose (words with spaces) exactly `columns` long. */
function prose(columns: number, prefix = ""): string {
  const words = "lorem ipsum dolor sit amet ".repeat(10);
  return prefix + words.slice(0, columns - prefix.length);
}

/** Every line number of a text, as when every line changed. */
function every(text: string): number[] {
  return text.split("\n").map((_, i) => i + 1);
}

describe("changedLines", () => {
  test("the added and changed lines of each file, in the new version; a removal or a deleted file adds none", () => {
    const diff = [
      "diff --git a/README.md b/README.md",
      "index 1111111..2222222 100644",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -3 +3 @@ one line changed",
      "-old",
      "+new",
      "@@ -10,0 +11,2 @@ two lines added",
      "+a",
      "+b",
      "@@ -20,2 +21,0 @@ two lines removed",
      "-x",
      "-y",
      "diff --git a/src/gone.ts b/src/gone.ts",
      "deleted file mode 100644",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-a",
      "-b",
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,3 @@",
      "+a",
      "+b",
      "+c",
    ].join("\n");
    assert.deepEqual(Object.fromEntries(changedLines(diff)), {
      "README.md": [3, 11, 12],
      "src/new.ts": [1, 2, 3],
    });
  });
});

describe("widthOf", () => {
  test("Markdown at 85 columns, comments in code at 90; the notes in work/, LEARNINGS.md and other files are not checked", () => {
    assert.deepEqual(widthOf("README.md"), { kind: "markdown", columns: 85 });
    assert.deepEqual(widthOf(".claude/skills/implement-task/SKILL.md"), { kind: "markdown", columns: 85 });
    for (const path of ["src/a.ts", "src/ui/app/b.tsx", "tools/build.mjs"]) {
      assert.deepEqual(widthOf(path), { kind: "comments", columns: 90 }, path);
    }
    for (const path of ["work/p/tasks/01-x.md", "LEARNINGS.md", "tla/KostkaProtocol.tla", "package.json"]) {
      assert.equal(widthOf(path), null, path);
    }
    assert.equal(MARKDOWN_COLUMNS, 85);
    assert.equal(COMMENT_COLUMNS, 90);
  });
});

describe("longLines in Markdown", () => {
  test("a changed line of prose longer than 85 columns fails, with its file, line and length", () => {
    const text = ["# Title", "", prose(85), prose(86), `- ${prose(90)}`, `> ${prose(87)}`, `1. ${prose(88)}`].join("\n");
    assert.deepEqual(longLines("README.md", text, every(text)), [
      { path: "README.md", line: 4, columns: 86, limit: 85 },
      { path: "README.md", line: 5, columns: 92, limit: 85 },
      { path: "README.md", line: 6, columns: 89, limit: 85 },
      { path: "README.md", line: 7, columns: 91, limit: 85 },
    ]);
  });

  test("columns are characters, not bytes", () => {
    const line = `${prose(84)}→`;
    assert.deepEqual(longLines("README.md", line, [1]), []);
    assert.deepEqual(longLines("README.md", `${line}·`, [1]), [{ path: "README.md", line: 1, columns: 86, limit: 85 }]);
  });

  test("a long line that did not change passes", () => {
    const text = [prose(100), prose(40)].join("\n");
    assert.deepEqual(longLines("README.md", text, [2]), []);
    assert.equal(longLines("README.md", text, [1, 2]).length, 1);
  });

  test("long code, Mermaid, front matter, tables, headings, URLs and single words pass", () => {
    const long = prose(120);
    const text = [
      "---",
      `description: ${long}`,
      "---",
      `# ${long}`,
      `### ${long}`,
      `| ${long} | a |`,
      "```ts",
      long,
      "```",
      "```mermaid",
      `  A --> B: ${long}`,
      "```",
      "````",
      "```",
      long,
      "````",
      "~~~",
      long,
      "~~~",
      `See ${prose(10)} https://example.com/${"u".repeat(90)}`,
      `- \`${"x".repeat(100)}\``,
    ].join("\n");
    assert.deepEqual(longLines("SKILL.md", text, every(text)), []);
    // The same lines, out of their blocks, fail: each skip is for the block, not the
    // line.
    const loose = [`description: ${long}`, long, `  A --> B: ${long}`].join("\n");
    assert.equal(longLines("SKILL.md", loose, every(loose)).length, 3);
  });

  test("a line after a closed fence is checked again", () => {
    const text = ["```", "code", "```", prose(90)].join("\n");
    assert.deepEqual(longLines("README.md", text, every(text)), [{ path: "README.md", line: 4, columns: 90, limit: 85 }]);
  });

  test("`---` that is not on the first line is a rule, not front matter", () => {
    const text = ["Text.", "---", prose(90), "---"].join("\n");
    assert.equal(longLines("README.md", text, every(text)).length, 1);
  });
});

describe("longLines in code", () => {
  test("a changed comment line longer than 90 columns fails; code and end-of-line comments pass", () => {
    const text = [
      prose(90, "// "),
      prose(91, "// "),
      prose(95, "  /** "),
      prose(92, "   * "),
      `const x = 1; ${prose(100, "// ")}`,
      `const s = "${prose(100)}";`,
      prose(91, "  /* "),
    ].join("\n");
    assert.deepEqual(longLines("src/a.ts", text, every(text)), [
      { path: "src/a.ts", line: 2, columns: 91, limit: 90 },
      { path: "src/a.ts", line: 3, columns: 95, limit: 90 },
      { path: "src/a.ts", line: 4, columns: 92, limit: 90 },
      { path: "src/a.ts", line: 7, columns: 91, limit: 90 },
    ]);
  });

  test("a comment of one word, or whose URL can't fit on a line of its own, passes", () => {
    const url = `https://example.com/${"u".repeat(80)}`;
    const text = [`// ${prose(20)} ${url}`, `// ${"x".repeat(100)}`, `   * ${"y".repeat(100)}`].join("\n");
    assert.deepEqual(longLines("tools/x.mjs", text, every(text)), []);
  });

  test("a long comment with a URL that fits on a line of its own fails: the words around it can move", () => {
    // tools/build.mjs's header once had a 130-column line ending in a short URL
    const text = `// ${prose(100)} https://127.0.0.1:8765 (the workbench needs http)`;
    assert.deepEqual(longLines("tools/build.mjs", text, [1]), [{ path: "tools/build.mjs", line: 1, columns: [...text].length, limit: 90 }]);
    assert.equal(longLines("README.md", `${prose(90)} https://example.com/a`, [1]).length, 1, "in Markdown too");
  });

  test("comments in .js files are checked like .ts", () => {
    assert.deepEqual(widthOf("docs/x.js"), { kind: "comments", columns: 90 });
    assert.equal(longLines("tools/x.js", prose(91, "// "), [1]).length, 1);
  });

  test("a file that is not checked gives nothing", () => {
    const text = prose(200);
    assert.deepEqual(longLines("LEARNINGS.md", text, [1]), []);
    assert.deepEqual(longLines("tla/KostkaProtocol.tla", `\\* ${text}`, [1]), []);
  });
});

describe("describeLongLines", () => {
  test("names each long line, and says what to do", () => {
    const lines = describeLongLines([{ path: "README.md", line: 4, columns: 86, limit: 85 }], "main");
    assert.equal(lines[0], "README.md:4: 86 columns, more than 85");
    assert.match(lines[1] ?? "", /1 line of prose changed since main is too long\. Rewrap/);
    assert.deepEqual(describeLongLines([], "main"), ["No line of prose changed since main is longer than its file's width."]);
  });
});
