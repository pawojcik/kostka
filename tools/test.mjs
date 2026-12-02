// Runs the local test tier (`npm test`): every test file, with the small part of the
// large matrices of cases that the local tier keeps (test/helpers/tier.ts), in under a
// minute on a small machine. The full tier (`npm run test:full`, and CI) is a plain
// `node --test`, each file in its own process.
//
// Starting a Node process and warming it up for kostka's code costs about a second of
// CPU per test file, and a small machine has few cores. So the local tier splits the
// files into SHARDS groups with node's own `--test-shard` (by their place in the
// sorted list, the same split on every run), and runs each group in one process
// (`--test-isolation=none`), the groups side by side. The files of a group share
// that process: a test that leaves global state behind can break another file's test
// here and not in the full tier, so tests keep their state in their own objects.
// Node's compile cache (.cache/node) keeps the compiled code between runs.
//
// It prints each group's output when the group ends, then the totals, and exits with
// 1 if any test failed. A group that runs longer than SHARD_LIMIT_MS is stopped, and
// counts as failed.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** How many groups of test files run side by side. */
const SHARDS = 4;

/** The longest a group may run: far above the local tier's minute, so reaching it
 * means a test hangs. */
const SHARD_LIMIT_MS = 10 * 60 * 1000;

/** Runs group `i` (1 to SHARDS), and resolves with its output and whether it passed. */
function runShard(i) {
  return new Promise((resolve) => {
    const args = ["--test", "--test-isolation=none", `--test-shard=${i}/${SHARDS}`, "test/**/*.test.ts"];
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
    }, SHARD_LIMIT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) output += `\ngroup ${i}/${SHARDS} ran longer than ${SHARD_LIMIT_MS / 60000} minutes and was stopped: a test hangs. Run its files alone (node --test <file>) to find it.\n`;
      resolve({ i, output, passed: code === 0 && !timedOut });
    });
  });
}

/** The number on the summary line `ℹ <name> <n>` of a group's output, or 0. */
function count(output, name) {
  const m = output.match(new RegExp(`^ℹ ${name} (\\d+)$`, "m"));
  return m ? Number(m[1]) : 0;
}

const startMs = performance.now();
console.log(`The local test tier, in ${SHARDS} groups side by side (npm run test:full runs every case).`);
const shards = await Promise.all(
  Array.from({ length: SHARDS }, (_, k) =>
    runShard(k + 1).then((s) => {
      console.log(`\n── group ${s.i}/${SHARDS} ${s.passed ? "passed" : "FAILED"} ──\n${s.output.trimEnd()}`);
      return s;
    })),
);
const total = (name) => shards.reduce((sum, s) => sum + count(s.output, name), 0);
const seconds = ((performance.now() - startMs) / 1000).toFixed(1);
const failed = shards.filter((s) => !s.passed).map((s) => `${s.i}/${SHARDS}`);
console.log(`\nlocal tier: ${total("tests")} tests, ${total("pass")} passed, ${total("fail")} failed, ${total("skipped")} skipped, in ${seconds} s`);
if (failed.length) {
  console.log(`failed: group${failed.length > 1 ? "s" : ""} ${failed.join(", ")} (see above)`);
  process.exit(1);
}
