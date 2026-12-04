// How CI splits its checks into parallel jobs (.github/workflows/deploy.yml): the full
// test tier in a few groups of test files, and the model checks one configuration per
// job, with the traces and the mutations in jobs of their own. A job waits for its
// machine and its setup (about 20 s) and then runs its part; the checks end when the
// slowest job does, not when every check has run one after another.
//
// The groups of test files are written out in TEST_GROUPS, by folder or file, and
// sized from one CI run's times (the slowest files are the Spark-style planner, about
// 13 s, and the TPC-DS loader, about 9 s). `testGroups` places every test file in its
// group and reports a file that is in no group or in two: CI fails then, so a new test
// file can't be left out of CI, or run twice. The model checks need no list: every
// tla/MC*.cfg, of the local tier and of the full tier, is a job of its own.
//
// `testGroups` and `tlaJobs` read no file, so the test can give them any files;
// `readTestFiles` and `readConfigs` read the repository's. The script around them (run
// when this file is the program):
// - `node tools/ci.ts matrix` reads the test files and the configurations, checks the
//   groups, and prints the two matrices as `tests=<json>` and `tla=<json>` lines, for
//   $GITHUB_OUTPUT;
// - `node tools/ci.ts test <group>` runs the full tier of one group's test files (as
//   `npm run test:full` runs them all), and exits with node --test's code.

import { readdirSync } from "node:fs";
import { join, sep } from "node:path";

/** A group of test files that one CI job runs: every file under one of `paths` (a
 * folder ending in "/", or a file). */
export interface TestGroup {
  readonly name: string;
  readonly paths: readonly string[];
}

/** The groups of test files, one CI job each. Their run times on CI are close (about
 * 20 s of CPU each), and each holds one or two of the slow files. */
export const TEST_GROUPS: readonly TestGroup[] = [
  { name: "spark", paths: ["test/engines/spark/"] },
  { name: "loaders", paths: ["test/loaders/"] },
  {
    name: "kostka-and-the-rest",
    paths: [
      "test/api/", "test/architecture.test.ts", "test/catalog/", "test/cluster/", "test/core/",
      "test/engines/kostka/", "test/execution/", "test/extend/", "test/helpers/", "test/sql/", "test/storage/",
      "test/tools/", "test/ui/",
    ],
  },
];

/** The checks of one CI matrix besides the configurations: the traces and the
 * mutations, each the argument it gives `npm run tla`. */
export const TLA_EXTRA_JOBS: readonly string[] = ["--traces", "--mutations"];

/** Every test file placed in its group, and what is wrong with the placing: a file in
 * no group, a file in two, a group with no file. CI runs the groups only when
 * `problems` is empty. */
export interface Placed {
  readonly files: ReadonlyMap<string, readonly string[]>;
  readonly problems: readonly string[];
}

const inPath = (file: string, path: string): boolean => (path.endsWith("/") ? file.startsWith(path) : file === path);

/** Places each test file (a path from the repository root) in the groups whose paths
 * hold it. */
export function testGroups(testFiles: readonly string[], groups: readonly TestGroup[]): Placed {
  const files = new Map<string, string[]>(groups.map((g) => [g.name, []]));
  const problems: string[] = [];
  for (const file of [...testFiles].sort()) {
    const holders = groups.filter((g) => g.paths.some((p) => inPath(file, p)));
    if (holders.length === 0) problems.push(`${file} is in no group: add it, or its folder, to a group in TEST_GROUPS (tools/ci.ts), or CI never runs it`);
    if (holders.length > 1) problems.push(`${file} is in ${holders.length} groups (${holders.map((g) => g.name).join(", ")}): keep it in one in TEST_GROUPS (tools/ci.ts), or CI runs it twice`);
    for (const g of holders) files.get(g.name)?.push(file);
  }
  for (const [name, fs] of files) {
    if (fs.length === 0) problems.push(`the group ${name} has no test file: remove it from TEST_GROUPS (tools/ci.ts), or fix its paths`);
  }
  return { files, problems };
}

/** The model checks' jobs: one per configuration (its name, as `npm run tla -- <name>`
 * takes it), then the extra ones. */
export function tlaJobs(configs: readonly string[]): readonly string[] {
  return [...[...configs].sort(), ...TLA_EXTRA_JOBS];
}

/** The test files under `<root>/test`, as paths from the repository root, sorted. */
export function readTestFiles(root: string): readonly string[] {
  return readdirSync(join(root, "test"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => `test/${f.split(sep).join("/")}`)
    .sort();
}

/** The model's configurations, of both tiers: the names of the tla/MC*.cfg files, sorted. */
export function readConfigs(root: string): readonly string[] {
  return readdirSync(join(root, "tla"))
    .filter((f) => /^MC\w*\.cfg$/.test(f))
    .map((f) => f.slice(0, -".cfg".length))
    .sort();
}

if (import.meta.main) await main();

/** The script: reads the test files and the configurations, then prints the
 * matrices or runs one group. */
async function main(): Promise<void> {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const usage = "usage: node tools/ci.ts matrix, or node tools/ci.ts test <group>";

  const placed = testGroups(readTestFiles(root), TEST_GROUPS);
  if (placed.problems.length > 0) {
    console.error(`The groups of test files for CI are wrong:\n- ${placed.problems.join("\n- ")}`);
    process.exit(1);
  }

  const [command, group, ...rest] = process.argv.slice(2);
  if (command === "matrix" && group === undefined) {
    console.log(`tests=${JSON.stringify(TEST_GROUPS.map((g) => g.name))}`);
    console.log(`tla=${JSON.stringify(tlaJobs(readConfigs(root)))}`);
    return;
  }
  if (command === "test" && group !== undefined && rest.length === 0) {
    const files = placed.files.get(group);
    if (files === undefined) {
      console.error(`There is no group ${group} of test files. The groups are ${TEST_GROUPS.map((g) => g.name).join(", ")}.`);
      process.exit(2);
    }
    console.log(`The full tier of the group ${group}: ${files.length} test files.`);
    const result = spawnSync(process.execPath, ["--test", ...files], {
      cwd: root,
      // the full tier's environment: keep it the same as test:full's in package.json
      env: { ...process.env, KOSTKA_TESTS: "full", NODE_COMPILE_CACHE: ".cache/node" },
      stdio: "inherit",
    });
    process.exit(result.status ?? 1);
  }
  console.error(usage);
  process.exit(2);
}
