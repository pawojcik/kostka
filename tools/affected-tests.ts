// Runs only the test files a change can affect (`npm run test:changed`), in the local
// tier. usage: npm run test:changed [-- <commit>]
//
// A test file is affected when its import graph reaches a changed file. The graph is
// read from the files' text: every relative `import … from "…"`, `export … from "…"`,
// `import "…"`, `import("…")` and `new URL("…", import.meta.url)`, followed
// transitively through `test/`, `src/` and `tools/`. The patterns also match such text
// inside comments and strings; that can only add edges, so it can only select more
// tests, never fewer.
//
// Three more rules cover what imports don't show:
// - A test that reads a folder as text instead of importing it (READS_AS_TEXT:
//   test/architecture.test.ts reads all of `src/`) is selected by any change in it.
// - A few files change how every test is installed, compiled or run (RUNS_EVERY_TEST:
//   package.json, package-lock.json, tsconfig.json, tools/test.mjs): a change to one
//   runs every test file.
// - A changed file in `test/helpers/` that no test reaches may be a helper not yet
//   imported: the graph cannot place it, so it runs every test file too.
// A changed file that no test reaches (a README, a skill) runs none.
//
// The graph itself, `affectedTests`, reads no git and no file: it is given the files
// and the changed paths, so it can be tested directly; `readSources` reads those files
// from disk. The script around them (run when this file is the program) takes the
// changed files from git: staged, unstaged and untracked since HEAD, or since the
// commit given as its argument. It prints which test files it runs and why, runs them
// with the local tier's runner, tools/test.mjs (every file as `npm test` does, or the
// selected ones in the same side-by-side groups), and exits with its code: 1 when a
// test failed.

import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";

/** Files whose change can affect every test: how the tests are installed, compiled or
 * run (tools/test.mjs is the local tier's runner). */
export const RUNS_EVERY_TEST: readonly string[] = ["package.json", "package-lock.json", "tsconfig.json", "tools/test.mjs"];

/** Tests that read a folder's files as text, not through imports, and that folder: any
 * change in it selects the test. */
export const READS_AS_TEXT: readonly { readonly test: string; readonly dir: string }[] = [
  { test: "test/architecture.test.ts", dir: "src/" },
];

/** The folders whose `.ts` and `.tsx` files make the graph. */
export const SOURCE_DIRS: readonly string[] = ["src", "test", "tools"];

/** The folder of the tests' shared helpers: a changed file in it that no test reaches
 * runs every test, since the graph cannot place it. */
export const HELPERS_DIR = "test/helpers/";

/** True for a test file: a `.test.ts` under `test/`. */
export function isTestFile(path: string): boolean {
  return path.startsWith("test/") && path.endsWith(".test.ts");
}

/** A test file to run, and the changed files its graph reaches (at least one). */
export type Selected = { readonly test: string; readonly changed: readonly string[] };

/** Which test files a change affects:
 * - `every`: a changed file affects every test (`changed` names it), and `tests` is
 *   every test file;
 * - `some`: exactly the test files whose graph reaches a changed file, each with the
 *   changed files it reaches (empty when no test reaches any). */
export type Affected =
  | { readonly kind: "every"; readonly changed: string; readonly tests: readonly string[] }
  | { readonly kind: "some"; readonly tests: readonly Selected[] };

// The quoted target of an import, an export from, a side-effect import or a dynamic
// import; and of a URL made relative to the module.
const IMPORT = /\b(?:from|import)\s*\(?\s*["']([^"'\n]+)["']/g;
const URL_OF_MODULE = /\bnew URL\(\s*["'`]([^"'`\n]+)["'`]\s*,\s*import\.meta\.url\s*\)/g;

/** The repository paths that the file at `path` (with text `text`) imports or reads
 * relatively. A target that is not relative (a package, `node:fs`) or that is built at
 * run time (a template with `${…}`) is left out. */
export function importsOf(path: string, text: string): readonly string[] {
  const targets = [...text.matchAll(IMPORT), ...text.matchAll(URL_OF_MODULE)].map((m) => m[1] ?? "");
  const dir = posix.dirname(path);
  const out = new Set<string>();
  for (const target of targets) {
    if (!target.startsWith("./") && !target.startsWith("../")) continue;
    if (target.includes("${")) continue;
    const resolved = posix.normalize(posix.join(dir, target.split("?")[0] ?? ""));
    if (!resolved.startsWith("../")) out.add(resolved);
  }
  return [...out].sort();
}

/** Every `.ts` and `.tsx` file of SOURCE_DIRS under `root`: its repository path (with
 * `/`) to its text. The script and the tests read the graph with this one function. */
export function readSources(root: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const dir of SOURCE_DIRS) {
    for (const entry of readdirSync(posix.join(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) continue;
      const path = posix.relative(root, posix.join(entry.parentPath, entry.name));
      files.set(path, readFileSync(posix.join(root, path), "utf8"));
    }
  }
  return files;
}

/** The test files that `changed` affects, given every source file of SOURCE_DIRS
 * (repository path, with `/`, to its text, as `readSources` gives them). Paths in `changed` that no
 * file has (a deleted file, a README, a fixture) still count: a file that imports a
 * deleted file is affected by its deletion. */
export function affectedTests(files: ReadonlyMap<string, string>, changed: readonly string[]): Affected {
  const tests = [...files.keys()].filter(isTestFile).sort();
  const every = changed.find((c) => RUNS_EVERY_TEST.includes(c));
  if (every !== undefined) return { kind: "every", changed: every, tests };

  const imports = new Map<string, readonly string[]>();
  for (const [path, text] of files) imports.set(path, importsOf(path, text));
  const changedSet = new Set(changed);
  const selected: Selected[] = [];
  const reachedByAny = new Set<string>();
  for (const test of tests) {
    const reached = reach(test, imports);
    for (const r of reached) reachedByAny.add(r);
    const readDirs = READS_AS_TEXT.filter((r) => r.test === test).map((r) => r.dir);
    const read = changed.filter((c) => readDirs.some((dir) => c.startsWith(dir)));
    const hits = [...new Set([...[...reached].filter((r) => changedSet.has(r)), ...read])].sort();
    if (hits.length > 0) selected.push({ test, changed: hits });
  }

  const unplaced = changed.find((c) => c.startsWith(HELPERS_DIR) && !reachedByAny.has(c));
  if (unplaced !== undefined) return { kind: "every", changed: unplaced, tests };
  return { kind: "some", tests: selected };
}

/** Every path the graph reaches from `start`, `start` included. */
function reach(start: string, imports: ReadonlyMap<string, readonly string[]>): ReadonlySet<string> {
  const seen = new Set<string>([start]);
  const todo = [start];
  // Each path enters `todo` once (guarded by `seen`), so the loop ends after at most
  // one pass per path in the graph.
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    for (const target of imports.get(next) ?? []) {
      if (seen.has(target)) continue;
      seen.add(target);
      todo.push(target);
    }
  }
  return seen;
}

/** The lines that say which test files run and why. */
export function describeAffected(affected: Affected, since: string): readonly string[] {
  switch (affected.kind) {
    case "every":
      return [`${affected.changed} changed since ${since}: it can affect every test, so all ${affected.tests.length} test files run.`];
    case "some":
      if (affected.tests.length === 0) return [`No test file reaches a file changed since ${since}: nothing to run.`];
      return [
        `${affected.tests.length} test file${affected.tests.length === 1 ? "" : "s"} reach${affected.tests.length === 1 ? "es" : ""} a file changed since ${since}:`,
        ...affected.tests.map((s) => `  ${s.test}  (reaches ${s.changed.join(", ")})`),
      ];
    default: {
      const never: never = affected;
      throw new Error(`unknown kind of selection: ${JSON.stringify(never)}`);
    }
  }
}

if (import.meta.main) await main();

/** The script: the changed files from git, the files from disk, then the local tier's
 * runner on the affected test files. */
async function main(): Promise<void> {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("..", import.meta.url));

  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error("usage: npm run test:changed [-- <commit>]: give at most one commit to compare with.");
    process.exit(2);
  }
  const since = args[0] ?? "HEAD";
  const git = (...gitArgs: string[]): string[] => {
    const out = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
    if (out.status !== 0) {
      console.error(`git ${gitArgs.join(" ")} failed:\n${out.stderr || out.error?.message}\nGive a commit git knows (npm run test:changed -- main), or none to compare with HEAD.`);
      process.exit(2);
    }
    return out.stdout.split("\n").filter((l) => l !== "");
  };
  // `git diff <commit>` compares the working tree (staged and unstaged) with the
  // commit; untracked files are listed apart. Both print paths from the repository root.
  const changed = [...new Set([...git("diff", "--name-only", since, "--"), ...git("ls-files", "--others", "--exclude-standard")])].sort();

  const affected = affectedTests(readSources(root), changed);
  for (const line of describeAffected(affected, since)) console.log(line);
  if (affected.kind === "some" && affected.tests.length === 0) process.exit(0);

  // Every test file: the local tier exactly as `npm test` runs it. Some: the same
  // runner, on those files only.
  const files = affected.kind === "every" ? [] : affected.tests.map((s) => s.test);
  console.log("");
  const result = spawnSync(process.execPath, [posix.join(root, "tools/test.mjs"), ...files], { cwd: root, stdio: "inherit" });
  process.exit(result.status ?? 1);
}
