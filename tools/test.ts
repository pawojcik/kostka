// Runs the local test tier (`npm test`): every test file, with the small part of the
// large matrices of cases that the local tier keeps (test/helpers/tier.ts), in under a
// minute on a small machine. The full tier (`npm run test:full`) is a plain
// `node --test`, each file in its own process; CI runs it in groups of test files, one
// job each (tools/ci.ts).
//
// Starting a Node process and warming it up for kostka's code costs about a second of
// CPU per test file. So the local tier splits the files into GROUPS groups and runs
// each group in one process (`--test-isolation=none`), the groups side by side. The
// run ends when the slowest group does, so the groups are balanced by how long their
// files take: a few files take far longer than the rest (SLOW_FILES, measured), and
// `localGroups` hands out the files slowest first, each to the group with the least
// time so far. The split depends only on the files and that table, so it is the same
// on every run.
//
// The files of a group share that process: a test that leaves global state behind can
// break another file's test here and not in the full tier, so tests keep their state
// in their own objects. Node's compile cache (.cache/node) keeps the compiled code
// between runs.
//
// Given test files as arguments (as `npm run test:changed` gives them), it runs only
// those, in as many groups as there are files, up to GROUPS.
//
// It prints each group's output when the group ends, then the totals, and exits with
// 1 if any test failed. A group that runs longer than GROUP_LIMIT_MS is stopped, and
// counts as failed.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readTestFiles } from "./ci.ts";

/** How many groups of test files run side by side. Memory, not cores, sets it on the
 * Raspberry Pi: a group's process grows to 150-210 MB, and of the Pi's 906 MB an agent
 * working there holds about 350. Measured there with every test file: 4 groups swap,
 * and took 55-87 s; 3 took 45.5 s; 2 took 42-46 s. */
export const GROUPS = 2;

/** The longest a group may run: far above the local tier's minute, so reaching it
 * means a test hangs. */
const GROUP_LIMIT_MS = 10 * 60 * 1000;

/** The seconds a test file not in SLOW_FILES is counted as: about what most of them
 * take, mostly starting up. */
export const USUAL_FILE_SECONDS = 1;

/** The test files that take far longer than the rest in the local tier, with their
 * seconds: each file run alone (`KOSTKA_TESTS=local node --test <file>`) on the
 * Raspberry Pi. Only their order and rough size matter, so measure them again when
 * the groups' times (printed at the end of each group) drift far apart. Every file
 * named here must exist: a stale name is reported, and the run stops. */
export const SLOW_FILES: ReadonlyMap<string, number> = new Map([
  ["test/engines/kostka/execution.test.ts", 18.3],
  ["test/engines/spark/execution.test.ts", 16.4],
  ["test/extend/range-join.test.ts", 16.1],
  ["test/extend/timestamp-diff.test.ts", 8.0],
  ["test/api/sql-vs-sqlite.test.ts", 7.3],
  ["test/extend/pruning-ranges.test.ts", 6.9],
  ["test/engines/spark/planner.test.ts", 7.0],
  ["test/execution/metrics.test.ts", 6.8],
  ["test/ui/session.test.ts", 6.4],
  ["test/api/golden.test.ts", 6.1],
  ["test/execution/cluster.test.ts", 4.6],
  ["test/engines/kostka/trace.test.ts", 4.4],
  ["test/tools/tla-traces.test.ts", 4.3],
  ["test/execution/units.test.ts", 4.2],
  ["test/engines/kostka/worker/prefetch.test.ts", 4.2],
  ["test/execution/transfers.test.ts", 3.8],
  ["test/engines/kostka/join-strategies.test.ts", 3.6],
  ["test/loaders/csv.test.ts", 3.3],
  ["test/extend/joins.test.ts", 2.9],
  ["test/ui/check-worker.test.ts", 2.9],
  ["test/extend/checks.test.ts", 2.8],
  ["test/engines/kostka/worker/worker.test.ts", 2.7],
  ["test/sql/compiler.test.ts", 2.6],
  ["test/extend/extension.test.ts", 2.5],
  ["test/extend/rules.test.ts", 2.5],
  ["test/core/functions.test.ts", 2.4],
  ["test/storage/writer.test.ts", 2.2],
  ["test/sql/names.test.ts", 2.1],
]);

/** Splits `files` into `count` groups (fewer when there are fewer files, none empty)
 * so that their seconds, by `seconds`, are close: the files slowest first (by name
 * when two take the same), each to the group with the fewest seconds so far (the
 * first such group on a tie). Each group's files are sorted by name. Every file is
 * in exactly one group. */
export function localGroups(files: readonly string[], seconds: (file: string) => number, count: number): readonly (readonly string[])[] {
  if (!Number.isInteger(count) || count < 1) throw new Error(`localGroups: ${count} groups; give at least 1`);
  const n = Math.min(count, files.length);
  const groups = Array.from({ length: n }, () => ({ files: [] as string[], seconds: 0 }));
  const slowestFirst = [...files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of slowestFirst) {
    // The fewest seconds so far; `groups` is not empty, since there is a file.
    const least = groups.reduce((best, g) => (g.seconds < best.seconds ? g : best));
    least.files.push(file);
    least.seconds += seconds(file);
  }
  const out = groups.map((g) => g.files.sort());
  if (out.flat().length !== files.length) throw new Error(`localGroups: placed ${out.flat().length} of ${files.length} files`);
  return out;
}

/** The seconds a test file is counted as when the groups are made. */
export function fileSeconds(file: string): number {
  return SLOW_FILES.get(file) ?? USUAL_FILE_SECONDS;
}

/** The names in SLOW_FILES that are not test files: each a problem to fix. */
export function staleSlowFiles(testFiles: readonly string[]): readonly string[] {
  const all = new Set(testFiles);
  return [...SLOW_FILES.keys()].filter((f) => !all.has(f));
}

/** The number on the summary line `ℹ <name> <n>` of a group's output, or 0. */
function count(output: string, name: string): number {
  const m = output.match(new RegExp(`^ℹ ${name} (\\d+)$`, "m"));
  return m ? Number(m[1]) : 0;
}

type GroupRun = { readonly i: number; readonly output: string; readonly passed: boolean };

/** Runs group `i` (1 to `of`), its `files` in one process, and resolves with its
 * output and whether it passed. */
function runGroup(root: string, i: number, of: number, files: readonly string[]): Promise<GroupRun> {
  return new Promise((resolve) => {
    const args = ["--test", "--test-isolation=none", ...files];
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: { ...process.env, KOSTKA_TESTS: "local", NODE_COMPILE_CACHE: ".cache/node" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, GROUP_LIMIT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) output += `\ngroup ${i}/${of} ran longer than ${GROUP_LIMIT_MS / 60000} minutes and was stopped: a test hangs. Run its files alone (node --test <file>) to find it.\n`;
      resolve({ i, output, passed: code === 0 && !timedOut });
    });
  });
}

async function main(): Promise<void> {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const all = readTestFiles(root);
  const stale = staleSlowFiles(all);
  if (stale.length > 0) {
    console.log(`SLOW_FILES in tools/test.ts names files that are not test files: ${stale.join(", ")}. Remove them, or fix their paths.`);
    process.exit(1);
  }
  const given = process.argv.slice(2);
  const groups = localGroups(given.length > 0 ? given : all, fileSeconds, GROUPS);

  const startMs = performance.now();
  const which = given.length > 0 ? `${given.length} test file${given.length === 1 ? "" : "s"}` : "every test file";
  console.log(`The local test tier, ${which}, in ${groups.length} group${groups.length === 1 ? "" : "s"} side by side (npm run test:full runs every case).`);
  const runs = await Promise.all(
    groups.map((files, k) =>
      runGroup(root, k + 1, groups.length, files).then((g) => {
        console.log(`\n── group ${g.i}/${groups.length} ${g.passed ? "passed" : "FAILED"} (${files.length} files, counted as ${files.reduce((s, f) => s + fileSeconds(f), 0).toFixed(1)} s) ──\n${g.output.trimEnd()}`);
        return g;
      })),
  );
  const total = (name: string): number => runs.reduce((sum, g) => sum + count(g.output, name), 0);
  const seconds = ((performance.now() - startMs) / 1000).toFixed(1);
  const failed = runs.filter((g) => !g.passed).map((g) => `${g.i}/${groups.length}`);
  console.log(`\nlocal tier: ${total("tests")} tests, ${total("pass")} passed, ${total("fail")} failed, ${total("skipped")} skipped, in ${seconds} s`);
  if (failed.length) {
    console.log(`failed: group${failed.length > 1 ? "s" : ""} ${failed.join(", ")} (see above)`);
    process.exit(1);
  }
}

if (import.meta.main) await main();
