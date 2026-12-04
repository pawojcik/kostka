// Refuses lines of prose, added or changed since a commit, that are longer than their
// file's width (`npm run lint:prose`). usage: npm run lint:prose [-- <commit>]
//
// Reviews kept sending back paragraphs left unwrapped after an edit. This check finds
// them before the push, and CI runs it on every push. It looks only at the lines a
// change adds or edits, so the long lines already in the repository don't fail it.
//
// The widths (columns are Unicode code points):
// - Markdown (`.md`): 85 columns, the width the README is wrapped to.
// - Comments in code (`.ts`, `.tsx`, `.js`, `.mjs`): 90 columns, indentation
//   included. A comment line is one that starts, after its indentation, with `//`,
//   `/*` or `*`. Code is not checked, nor a comment at the end of a line of code. Most
//   comments in the repository end by column 88, so 90 leaves a little slack.
// Other files are not checked: `.tla` comments sit among formulas, whose lines can't
// be rewrapped like prose.
//
// A line that can't be wrapped is not prose, and is skipped:
// - in Markdown: a fenced code block (Mermaid included) with its fences, the YAML
//   front matter at the top of a file (a skill's description), a table row, a heading;
// - anywhere: a line that is one word after its indentation, list marker or comment
//   marker, and a line whose longest word (a URL, a long path) does not fit on a line
//   of its own after them: a wrap can't make it fit. A long line with a short URL in
//   it is checked: the words around the URL can move to other lines.
// Two kinds of Markdown file are skipped whole, since they are not wrapped by hand and
// no review reads their wrap: the notes of a project in `work/` (task Logs, written by
// agents and committed by the orchestrator), and `LEARNINGS.md` (`fold-learnings`
// writes each lesson as one line per bullet).
//
// `changedLines` and `longLines` read no git and no file, so the tests give them any
// diff and text. The script around them (run when this file is the program) diffs the
// working tree (staged and unstaged) against the merge base of HEAD and the commit
// given (HEAD when none is), counts every line of an untracked file as changed, prints
// each long line with its file, line number and length, and exits 1 if there is one.

import { posix } from "node:path";

/** How a file's lines are checked: its kind and the most columns a line of prose may
 * take. */
export type Width =
  | { readonly kind: "markdown"; readonly columns: number }
  | { readonly kind: "comments"; readonly columns: number };

export const MARKDOWN_COLUMNS = 85;
export const COMMENT_COLUMNS = 90;

/** Markdown files that are not wrapped by hand: the folder `work/`, and LEARNINGS.md. */
export const SKIPPED_MARKDOWN: readonly string[] = ["work/", "LEARNINGS.md"];

/** How the file at `path` (a repository path, with `/`) is checked, or null when it is
 * not. */
export function widthOf(path: string): Width | null {
  if (path.endsWith(".md")) {
    if (SKIPPED_MARKDOWN.some((s) => (s.endsWith("/") ? path.startsWith(s) : path === s))) return null;
    return { kind: "markdown", columns: MARKDOWN_COLUMNS };
  }
  if (/\.(ts|tsx|js|mjs)$/.test(path)) return { kind: "comments", columns: COMMENT_COLUMNS };
  return null;
}

/** The lines (1-based, in the new version) that a diff adds or changes, per file, from
 * `git diff --unified=0` output. A deleted file has none. */
export function changedLines(diff: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  let file: string | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4);
      file = target.startsWith("b/") ? target.slice(2) : null;
      continue;
    }
    // A hunk header: `@@ -<old>[,<count>] +<start>[,<count>] @@`; a count of 0 adds no
    // line (a hunk that only removes lines).
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk === null || file === null) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    const lines = out.get(file) ?? [];
    for (let i = 0; i < count; i++) lines.push(start + i);
    out.set(file, lines);
  }
  return out;
}

/** A line of prose longer than its file's width. */
export type LongLine = {
  readonly path: string;
  readonly line: number;
  readonly columns: number;
  readonly limit: number;
};

/** The lines among `lines` (1-based) of the file at `path`, whose text is `text`, that
 * are prose and longer than the file's width. Empty for a file that is not checked. */
export function longLines(path: string, text: string, lines: readonly number[]): LongLine[] {
  const width = widthOf(path);
  if (width === null) return [];
  const all = text.split("\n");
  const prose = proseLines(width, all);
  const out: LongLine[] = [];
  for (const n of [...new Set(lines)].sort((a, b) => a - b)) {
    const line = all[n - 1];
    if (line === undefined || !prose[n - 1]) continue;
    const columns = [...line].length;
    if (columns > width.columns) out.push({ path, line: n, columns, limit: width.columns });
  }
  return out;
}

/** For each line of a file, whether it is prose that a wrap can shorten. The whole file
 * is read, since whether a line is in a fenced block or in the front matter depends on
 * the lines before it. */
function proseLines(width: Width, lines: readonly string[]): boolean[] {
  switch (width.kind) {
    case "markdown":
      return markdownProse(lines, width.columns);
    case "comments":
      return lines.map((l) => {
        const m = /^\s*(?:\/\/+|\/\*+|\*+\/?)\s*(.*)$/.exec(l);
        return m !== null && wrappable(l, m[1] ?? "", width.columns);
      });
    default: {
      const never: never = width;
      throw new Error(`unknown kind of width: ${JSON.stringify(never)}`);
    }
  }
}

function markdownProse(lines: readonly string[], columns: number): boolean[] {
  const out: boolean[] = [];
  // The front matter runs from a `---` on the first line to the next `---`.
  let inFrontMatter = lines[0] === "---";
  // The opening fence of the code block the line is in (``` or ~~~, at least three),
  // or null outside one. A block closes at a fence of the same character, at least as
  // long.
  let fence: string | null = null;
  for (const [i, line] of lines.entries()) {
    const trimmed = line.trim();
    if (inFrontMatter) {
      out.push(false);
      if (i > 0 && trimmed === "---") inFrontMatter = false;
      continue;
    }
    const marker = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (fence !== null) {
      out.push(false);
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      out.push(false);
      continue;
    }
    const isTable = trimmed.startsWith("|");
    const isHeading = trimmed.startsWith("#");
    const body = trimmed.replace(/^(?:[-*+>]|\d+[.)])\s+/, "");
    out.push(!isTable && !isHeading && wrappable(line, body, columns));
  }
  return out;
}

/** Whether a wrap could make `line` fit in `columns`: its text after its markers
 * (`body`) has a space to break at, and its longest word (a URL, a path) fits on a
 * line of its own, after the line's indentation and markers. */
function wrappable(line: string, body: string, columns: number): boolean {
  const text = body.trim();
  if (!/\s/.test(text)) return false;
  const prefix = [...line.trimEnd()].length - [...body.trimEnd()].length;
  const longestWord = Math.max(...text.split(/\s+/).map((w) => [...w].length));
  return prefix + longestWord <= columns;
}

/** The lines that report the long lines. */
export function describeLongLines(long: readonly LongLine[], since: string): readonly string[] {
  if (long.length === 0) return [`No line of prose changed since ${since} is longer than its file's width.`];
  return [
    ...long.map((l) => `${l.path}:${l.line}: ${l.columns} columns, more than ${l.limit}`),
    `${long.length} line${long.length === 1 ? "" : "s"} of prose changed since ${since} ${long.length === 1 ? "is" : "are"} too long. Rewrap each paragraph to its file's width (Markdown ${MARKDOWN_COLUMNS} columns, comments in code ${COMMENT_COLUMNS}), then run this again.`,
  ];
}

if (import.meta.main) await main();

/** The script: the changed lines from git, the files from disk, then the report. */
async function main(): Promise<void> {
  const { spawnSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("..", import.meta.url));

  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error("usage: npm run lint:prose [-- <commit>]: give at most one commit to compare with.");
    process.exit(2);
  }
  const since = args[0] ?? "HEAD";
  const git = (...gitArgs: string[]): string => {
    const out = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (out.status !== 0) {
      console.error(`git ${gitArgs.join(" ")} failed:\n${out.stderr || out.error?.message}\nGive a commit git knows (npm run lint:prose -- main), or none to compare with HEAD.`);
      process.exit(2);
    }
    return out.stdout;
  };
  // The merge base, so that on a branch made from an older main the lines main changed
  // since then don't count as this branch's.
  const base = git("merge-base", since, "HEAD").trim();
  const changed = changedLines(git("-c", "core.quotePath=false", "diff", "--unified=0", "--no-color", "--no-ext-diff", base, "--"));
  const untracked = git("ls-files", "--others", "--exclude-standard").split("\n").filter((l) => l !== "");
  const long: LongLine[] = [];
  for (const path of [...new Set([...changed.keys(), ...untracked])].sort()) {
    if (widthOf(path) === null) continue;
    const text = readFileSync(posix.join(root, path), "utf8");
    const lines = changed.get(path) ?? text.split("\n").map((_, i) => i + 1);
    long.push(...longLines(path, text, lines));
  }
  for (const line of describeLongLines(long, since)) console.log(line);
  process.exit(long.length === 0 ? 0 : 1);
}
