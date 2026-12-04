// Runs the model checks of the TLA+ model in tla/ (`npm run tla`): TLC, the TLA+
// model checker, on every tla/MC*.cfg of the local tier (each with the MC*.tla of the
// same name), then the traces; or on the ones named (`npm run tla -- MCScan`, of
// either tier). It prints, for each configuration, the distinct states TLC explored
// and the time it took, and stops at the first failure with TLC's output, which has
// the counterexample.
//
// Tiers, as the tests have: a configuration is in the full tier when its .cfg has a
// line `\* Tier: full`, and in the local tier when it has no Tier line. The local
// tier's instances are small, each under 5 minutes on a Raspberry Pi, for a quick
// check while working on the model. `npm run tla -- --full` runs both tiers, then the
// traces. CI runs every configuration of both tiers, each in a job of its own
// (tools/ci.ts), so a full-tier instance may take as long as CI's budget for one
// configuration (README.md, The model).
//
// TLC is in tla2tools.jar. This script downloads the pinned release into .cache/tla/
// once, checks its SHA-256, and refuses a jar that does not match. It needs `java`
// (17 or newer) on PATH.
//
// Known bugs: when TLC finds that the code's protocol breaks a property, the bug is
// recorded in tla/KNOWN.md and listed in KNOWN below, and nobody fixes the code in the
// same change. A configuration with a known bug passes only when TLC reports exactly
// that violation, and fails when the violation is gone (a fix must remove the entry)
// or when another property breaks. TLC stops at the first violation, so a
// configuration has at most one known bug.
//
// Mutations (`npm run tla -- --mutations`, or `-- --mutations <name>...`): each
// tla/mutations/<name>.cfg checks a copy of the model with one rule broken, and names
// on a line `\* Expect: <property>` the property TLC must report. It passes only when
// TLC reports that one; every mutation runs, and the ones that did not are named at
// the end. They show that each property can fail, and fails for the bug it is for.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const tlaDir = join(root, "tla");
const cacheDir = join(root, ".cache", "tla");

/** The TLC release this repository is checked with. */
const TLA_TOOLS = {
  version: "1.7.4",
  url: "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar",
  sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
};
const jarPath = join(cacheDir, "tla2tools.jar");

/** Java 17 is the oldest that runs this TLC. */
const MIN_JAVA = 17;

/**
 * Known bugs, one per configuration at most: { config, property, bug }. `property`
 * is the name TLC reports (an invariant, a temporal property, or "Deadlock"); `bug`
 * is one line, with the details in tla/KNOWN.md.
 */
const KNOWN = [];

class Failure extends Error {}

function fail(message) {
  throw new Failure(message);
}

// --- Java and the jar -----------------------------------------------------------

function checkJava() {
  const r = spawnSync("java", ["-version"], { encoding: "utf8" });
  const where = "Install a JRE, for example Temurin from https://adoptium.net/temurin/releases/, and put its bin/ folder on PATH.";
  if (r.error) fail(`TLC needs Java ${MIN_JAVA} or newer, and there is no \`java\` on PATH. ${where}`);
  // `java -version` prints to stderr: openjdk version "21.0.5" or java version "1.8.0_392"
  const m = /version "(\d+)(?:\.(\d+))?/.exec(r.stderr + r.stdout);
  if (!m) fail(`could not read the version of \`java\` from: ${(r.stderr + r.stdout).trim()}. TLC needs Java ${MIN_JAVA} or newer. ${where}`);
  const major = m[1] === "1" ? Number(m[2]) : Number(m[1]);
  if (major < MIN_JAVA) fail(`TLC needs Java ${MIN_JAVA} or newer, and \`java\` on PATH is Java ${major}. ${where}`);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The pinned tla2tools.jar in .cache/tla/: downloaded once, and checked every time. */
async function ensureJar() {
  if (existsSync(jarPath)) {
    const got = sha256(readFileSync(jarPath));
    if (got !== TLA_TOOLS.sha256) {
      fail(`${jarPath} has SHA-256 ${got}, not the pinned ${TLA_TOOLS.sha256} (tla2tools.jar ${TLA_TOOLS.version}): it is damaged or another version, so it is not run. Delete it (rm ${jarPath}) and run npm run tla again to download it.`);
    }
    return;
  }
  mkdirSync(cacheDir, { recursive: true });
  console.log(`downloading tla2tools.jar ${TLA_TOOLS.version} into .cache/tla/ (once)`);
  const res = await fetch(TLA_TOOLS.url);
  if (!res.ok) fail(`could not download ${TLA_TOOLS.url}: HTTP ${res.status}. Check the network and run again.`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== TLA_TOOLS.sha256) fail(`the download of ${TLA_TOOLS.url} has SHA-256 ${got}, not the pinned ${TLA_TOOLS.sha256}: it was not saved. Run again; if it keeps happening, the release changed and tools/tla.mjs needs a new pin.`);
  // written whole, then renamed, so that a stopped download never leaves half a jar
  writeFileSync(`${jarPath}.part`, bytes);
  renameSync(`${jarPath}.part`, jarPath);
}

// --- TLC ------------------------------------------------------------------------

/** The names a configuration lists under a section: `keyword` is "INVARIANT" or
 * "PROPERTY" (each also has a plural form). A section runs until the next keyword,
 * a word in capitals (or with underscores, as CHECK_DEADLOCK) at the start of a line. */
function listed(cfg, keyword) {
  const head = new RegExp(`^${keyword === "PROPERTY" ? "PROPERT(Y|IES)" : "INVARIANTS?"}\\b`);
  const names = [];
  let inside = false;
  for (const line of cfg.split("\n").map((l) => l.replace(/\\\*.*$/, "").trim())) {
    if (/^[A-Z_]+(\s|$)/.test(line)) inside = head.test(line);
    if (inside) names.push(...line.replace(head, "").split(/\s+/).filter(Boolean));
  }
  return names;
}

/** The names the modules in tla/ define as action properties: `Name == [][...]_vars`. */
function actionProperties() {
  const names = new Set();
  for (const f of readdirSync(tlaDir).filter((x) => x.endsWith(".tla"))) {
    for (const m of readFileSync(join(tlaDir, f), "utf8").matchAll(/^(\w+) == \[\]\[/gm)) names.add(m[1]);
  }
  return names;
}

/** The property TLC reports as violated, null when it found none, or undefined when
 * TLC failed for another reason (a parse error, a failed ASSUME, an evaluation error). */
function violation(out, code, cfg) {
  if (code === 0 && /Model checking completed\. No error has been found\./.test(out)) return null;
  const inv = /Error: Invariant (\w+) is violated/.exec(out);
  if (inv) return inv[1];
  const act = /Error: Action property (\w+) is violated/.exec(out);
  if (act) return act[1];
  if (/Error: Deadlock reached/.test(out)) return "Deadlock";
  if (/Error: Temporal properties were violated/.test(out)) {
    // TLC does not say which one: it is the one, when the configuration has one
    // besides its action properties (`Name == [][...]_vars`), which TLC names
    const names = listed(cfg, "PROPERTY").filter((n) => !actionProperties().has(n));
    return names.length === 1 ? names[0] : `one of the temporal properties (${names.join(", ")})`;
  }
  return undefined;
}

const S_PER_MIN = 60;
function duration(ms) {
  // minutes from the rounded seconds too, so that 59.6 s reads "1 min 0 s", not "0 min 0 s"
  const s = Math.round(ms / 1000);
  return s < S_PER_MIN ? `${s} s` : `${Math.floor(s / S_PER_MIN)} min ${s % S_PER_MIN} s`;
}

/** Runs TLC on `<rel>.cfg` with `<rel>.tla`, a path under tla/ (`MCScan`, or
 * `mutations/OldAttempt`), from tla/, so that a module in a folder there finds the
 * modules it extends. Returns the configuration's text, TLC's output and exit code,
 * the property TLC reports as violated (see `violation`), and the first words of a
 * report: the name, the states and the time. */
function runTLC(rel, dir = tlaDir) {
  const name = basename(rel);
  const cfg = readFileSync(join(dir, `${rel}.cfg`), "utf8");
  // TLC writes into a file as it goes, so that a long run can be followed with
  // `tail -f .cache/tla/<name>.out`
  const outPath = join(cacheDir, `${name}.out`);
  const fd = openSync(outPath, "w");
  const start = performance.now();
  const r = spawnSync("java", [
    // English number formats whatever the machine's locale, for the counts read below
    "-Duser.language=en", "-Duser.country=US",
    // a module elsewhere (a trace in .cache/tla/traces/) finds the model's modules
    `-DTLA-Library=${tlaDir}`,
    "-XX:+UseParallelGC", "-cp", jarPath, "tlc2.TLC",
    "-config", `${rel}.cfg`, "-workers", "auto", "-cleanup",
    "-metadir", join(cacheDir, "states", name),
    `${rel}.tla`,
  ], { cwd: dir, stdio: ["ignore", fd, fd] });
  const ms = performance.now() - start;
  closeSync(fd);
  if (r.error) fail(`could not run TLC on ${rel}: ${r.error.message}`);
  const out = readFileSync(outPath, "utf8");
  // the last count is the total (the ones before are progress reports)
  const counts = [...out.matchAll(/([\d,]+) distinct states found/g)];
  const states = counts.length ? Number(counts[counts.length - 1][1].replaceAll(",", "")).toLocaleString("en") : "?";
  const head = `${name}: ${states} distinct states, ${duration(ms)}`;
  return { cfg, out, exit: r.status, found: violation(out, r.status, cfg), head };
}

/** Runs TLC on one configuration; returns true when it passed. */
function check(name) {
  const { cfg, out, exit, found, head } = runTLC(name);
  const known = KNOWN.find((k) => k.config === name);
  if (found === undefined) {
    console.log(`${head}: TLC failed (exit ${exit})\n\n${out}`);
    return false;
  }
  if (found === null && !known) {
    console.log(`${head}: every property holds (${[...listed(cfg, "INVARIANT"), ...listed(cfg, "PROPERTY")].join(", ")})`);
    return true;
  }
  if (found === null) {
    console.log(`${head}: the known bug (${known.property}) no longer happens. If it was fixed, remove its entry from KNOWN in tools/tla.mjs and from tla/KNOWN.md.`);
    return false;
  }
  if (known && found === known.property) {
    console.log(`${head}: known bug, ${known.property} is violated: ${known.bug} (tla/KNOWN.md)`);
    return true;
  }
  console.log(`${head}: ${found} is violated${known ? ` (the known bug here is ${known.property})` : ""}. TLC's output, with the counterexample, is below and in .cache/tla/${name}.out.\n\n${out}`);
  return false;
}

// --- mutations ------------------------------------------------------------------

/** The property mutation `name` must break: its configuration names it on a comment
 * line `\* Expect: <property>`, as TLC reports it (see `violation`). */
function expected(name, cfg) {
  const m = /^\\\* Expect: (\w+)\s*$/m.exec(cfg);
  if (!m) fail(`tla/mutations/${name}.cfg does not say which property the mutation must break. Add a line "\\* Expect: <property>", with the name TLC reports (an invariant, a temporal property, or Deadlock).`);
  return m[1];
}

/** Runs TLC on one mutation: a copy of the model with one rule broken. It passes
 * only when TLC reports the property the mutation names, and no other; returns
 * true when it did. */
function checkMutation(name) {
  const { cfg, out, exit, found, head } = runTLC(`mutations/${name}`);
  const want = expected(name, cfg);
  if (found === want) {
    console.log(`${head}: ${want} is violated, as expected`);
    return true;
  }
  if (found === undefined) {
    console.log(`${head}: TLC failed (exit ${exit}), and ${want} should be violated\n\n${out}`);
  } else if (found === null) {
    console.log(`${head}: every property holds, and ${want} should be violated: the broken rule is not caught. Check that the configuration still reaches it, and that ${want} still checks what it is for.`);
  } else {
    console.log(`${head}: ${found} is violated, and ${want} should be. TLC's output, with the counterexample, is below and in .cache/tla/${name}.out.\n\n${out}`);
  }
  return false;
}

// --- traces ---------------------------------------------------------------------

/** Why the runs in KNOWN_TRACES are rejected: the model's limit and the code's
 * differ, until the coordinator keeps the new one. */
const QUEUE_PER_PIPELINE = "the code queues up to 2 splits per worker and pipeline, and here sends a split to a worker that already has 2 of other pipelines, more than the model's QueueDepth of 2 per worker; task 07 removes these entries, once the coordinator keeps the new limit (task 05)";

/**
 * Runs the model rejects because of a known bug in the code, or because the code
 * does not follow the model's design yet, recorded in tla/KNOWN.md:
 * { query, stop, rec, bug }, where `query` is a name in TRACE_QUERIES
 * (tools/tla-traces.ts), `stop` the steps after which a node stopped (null: no stop)
 * and `rec` the record of its history the model rejects. Such a run passes only when
 * the model rejects it at that record.
 */
const KNOWN_TRACES = [
  { query: "shuffle_join", stop: 6, rec: 16, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 9, rec: 19, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 12, rec: 22, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 15, rec: 25, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 18, rec: 28, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 21, rec: 31, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 24, rec: 34, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 27, rec: 37, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 30, rec: 42, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 33, rec: 45, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 36, rec: 51, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 39, rec: 54, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 42, rec: 57, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 45, rec: 60, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 48, rec: 63, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 51, rec: 66, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 54, rec: 69, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 57, rec: 72, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 60, rec: 76, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 63, rec: 79, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 66, rec: 83, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 69, rec: 90, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 72, rec: 94, bug: QUEUE_PER_PIPELINE },
  { query: "shuffle_join", stop: 75, rec: 97, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 6, rec: 15, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 9, rec: 18, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 12, rec: 21, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 15, rec: 24, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 18, rec: 27, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 21, rec: 30, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 24, rec: 33, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 27, rec: 36, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 30, rec: 39, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 36, rec: 49, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 39, rec: 52, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 42, rec: 55, bug: QUEUE_PER_PIPELINE },
  { query: "broadcast_limit", stop: 45, rec: 61, bug: QUEUE_PER_PIPELINE },
  { query: "count", stop: 33, rec: 41, bug: QUEUE_PER_PIPELINE },
];

const tracesDir = join(cacheDir, "traces");
const badTracesDir = join(tlaDir, "bad-traces");

/** Writes a trace module into .cache/tla/traces/ and runs TLC on it. Returns TLC's
 * run (see `runTLC`) and the verdict on each trace, by its number (1, 2...). */
function checkModule(t, name, plan, traces, maxStops) {
  const { tla, cfg } = t.traceModule(name, plan, traces, maxStops);
  writeFileSync(join(tracesDir, `${name}.tla`), tla);
  writeFileSync(join(tracesDir, `${name}.cfg`), cfg);
  const run = runTLC(name, tracesDir);
  if (run.found !== null) {
    const why = run.found === undefined ? `TLC failed (exit ${run.exit})` : `${run.found} is violated by a run of the code`;
    console.log(`${run.head}: ${why}. TLC's output is below and in .cache/tla/${name}.out.\n\n${run.out}`);
    return null;
  }
  return { ...run, verdicts: t.parseVerdicts(run.out, traces.length) };
}

/** Where a trace was rejected, for people: the record of the history, the model's
 * step, and what the model had then. For that, TLC checks the trace again up to the
 * step, with the step marked diagnose (KostkaTrace prints the model's state at it). */
function rejection(t, name, trace, steps, verdict) {
  const step = steps[verdict.step - 1];
  if (!step) return `rejected at step ${verdict.step}, which the trace does not have`;
  const record = trace.records[step.rec];
  const why = checkModule(t, `${name}_why`, trace, [{ name: `${name}, up to step ${verdict.step}`, steps: steps.slice(0, verdict.step), diagnose: true }], 1);
  return [
    `rejected at record ${step.rec} of its history: "${record.text}"`,
    `  the model's step: ${t.describeStep(step)}`,
    `  the model had: ${(why && t.parseWhy(why.out)) ?? `(TLC printed nothing: see .cache/tla/${name}_why.out)`}`,
  ].join("\n");
}

/** Runs the queries, checks their traces against the model, and checks that each bad
 * trace is rejected at its record. Returns true when all is as it should be. */
async function checkTraces() {
  const start = performance.now();
  const t = await import("./tla-traces.ts");
  const db = await t.traceDatabase();
  const runs = await t.runTraces(db, t.TRACE_QUERIES);
  const problems = t.coverageProblems(runs, t.TRACE_QUERIES);
  if (problems.length) {
    console.log(`traces: they do not show what trace validation is for: ${problems.join("; ")}. Check TRACE_QUERIES and the stops in tools/tla-traces.ts.`);
    return false;
  }
  for (const k of KNOWN_TRACES) {
    if (!runs.some((r) => r.query === k.query && (r.stop?.afterSteps ?? null) === k.stop)) fail(`the known bug "${k.bug}" in tools/tla.mjs is for a run of ${k.query} with stop ${k.stop}, and there is no such run. Fix or remove the entry.`);
  }
  mkdirSync(tracesDir, { recursive: true });
  let ok = true;
  const groups = t.byPlan(runs);
  for (const [g, group] of groups.entries()) {
    const query = group[0].query;
    const name = `Trace_${query}${groups.filter((x) => x[0].query === query).length > 1 ? `_${g}` : ""}`;
    const traces = group.map((r) => ({ name: t.runName(r), steps: t.modelSteps(r.trace) }));
    const maxStops = Math.max(...group.map((r) => (r.stop ? 1 : 0)));
    const checked = checkModule(t, name, group[0].trace, traces, maxStops);
    if (!checked) return false;
    let accepted = 0;
    const lines = [];
    group.forEach((run, i) => {
      const v = checked.verdicts.get(i + 1);
      const known = KNOWN_TRACES.find((k) => k.query === run.query && (run.stop?.afterSteps ?? null) === k.stop);
      if (v.accepted && !known) {
        accepted++;
      } else if (v.accepted) {
        lines.push(`  ${traces[i].name}: the known bug (${known.bug}) no longer happens. If it was fixed, remove its entry from KNOWN_TRACES in tools/tla.mjs and from tla/KNOWN.md.`);
        ok = false;
      } else if (known && traces[i].steps[v.step - 1]?.rec === known.rec) {
        lines.push(`  ${traces[i].name}: known: ${known.bug} (tla/KNOWN.md); ${rejection(t, `${name}_${i + 1}`, run.trace, traces[i].steps, v)}`);
      } else if (known) {
        lines.push(`  ${traces[i].name}: known to be rejected at record ${known.rec} (${known.bug}), and it was ${rejection(t, `${name}_${i + 1}`, run.trace, traces[i].steps, v)}. Fix the entry in KNOWN_TRACES in tools/tla.mjs, or the code.`);
        ok = false;
      } else {
        lines.push(`  ${traces[i].name}: ${rejection(t, `${name}_${i + 1}`, run.trace, traces[i].steps, v)}`);
        ok = false;
      }
    });
    console.log(`${checked.head}: ${accepted} of ${group.length} traces accepted${lines.length ? `\n${lines.join("\n")}` : ""}`);
  }
  // bad traces: each must be rejected at its record
  const fixtures = existsSync(badTracesDir) ? readdirSync(badTracesDir).filter((f) => f.endsWith(".ts")).sort() : [];
  if (!fixtures.length) {
    console.log(`traces: there are no bad traces in tla/bad-traces/, and trace validation must show that it rejects them`);
    return false;
  }
  for (const f of fixtures) {
    const name = basename(f, ".ts").replace(/\W/g, "_");
    const { badTrace: bad } = await import(pathToFileURL(join(badTracesDir, f)).href);
    // a run the queries made, or else the fixture's own run of one of them
    const query = t.TRACE_QUERIES.find((q) => q.name === bad.query);
    if (!query) fail(`tla/bad-traces/${f} edits a run of ${bad.query}, which is not a query of TRACE_QUERIES (${t.TRACE_QUERIES.map((q) => q.name).join(", ")}). Pick one of them.`);
    const run = runs.find((r) => r.query === bad.query && (r.stop?.afterSteps ?? null) === (bad.stop?.afterSteps ?? null) && (r.stop?.node ?? null) === (bad.stop?.node ?? null))
      ?? await t.runOnce(db, query, bad.stop);
    const { trace, at } = bad.edit(run.trace);
    const steps = t.modelSteps(trace);
    const checked = checkModule(t, `Bad_${name}`, trace, [{ name: `bad trace ${name}`, steps }], 1);
    if (!checked) return false;
    const v = checked.verdicts.get(1);
    const record = trace.records[at];
    if (!v.accepted && steps[v.step - 1]?.rec === at) {
      console.log(`${checked.head}: ${bad.what}: ${rejection(t, `Bad_${name}`, trace, steps, v)}, as expected`);
    } else {
      console.log(`${checked.head}: ${bad.what}: it should be rejected at record ${at} ("${record?.text}"), and it was ${v.accepted ? "accepted" : rejection(t, `Bad_${name}`, trace, steps, v)}`);
      ok = false;
    }
  }
  console.log(`traces: ${runs.length} runs of ${t.TRACE_QUERIES.length} queries and ${fixtures.length} bad traces checked in ${duration(performance.now() - start)}`);
  return ok;
}

// --- main -----------------------------------------------------------------------

const USAGE = "Usage: npm run tla [-- --full], npm run tla -- <configuration>..., npm run tla -- --mutations [<mutation>...], or npm run tla -- --traces";

/** The names of the `<name>.cfg` files in a folder that match `pattern`, sorted. */
const configs = (dir, pattern) => readdirSync(dir).filter((f) => pattern.test(f)).map((f) => f.slice(0, -4)).sort();

/** The tier of configuration `name`: "full" when its .cfg has the line
 * `\* Tier: full`, "local" when it has no Tier line. */
function tier(name) {
  const m = /^\\\* Tier:(.*)$/m.exec(readFileSync(join(tlaDir, `${name}.cfg`), "utf8"));
  if (!m) return "local";
  if (m[1].trim() !== "full") fail(`tla/${name}.cfg has the line "\\* Tier:${m[1]}", and the only tier a configuration names is full ("\\* Tier: full"). A configuration of the local tier has no Tier line.`);
  return "full";
}

/** Checks the configurations named, in order, and stops at the first that fails.
 * Returns true when every one passed, and sets the exit code to 1 when one did not. */
function checkConfigs(names) {
  for (const name of names) {
    if (!check(name)) {
      process.exitCode = 1;
      return false;
    }
  }
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--traces") {
    if (args.length > 1) fail(`--traces runs every trace, and takes no names. ${USAGE}.`);
    checkJava();
    await ensureJar();
    if (!(await checkTraces())) process.exitCode = 1;
    return;
  }
  const mutations = args[0] === "--mutations";
  const full = args[0] === "--full";
  if (full && args.length > 1) fail(`--full checks every configuration of both tiers and then the traces, and takes no names. ${USAGE}.`);
  const names = mutations || full ? args.slice(1) : args;
  const all = mutations ? configs(join(tlaDir, "mutations"), /^\w+\.cfg$/) : configs(tlaDir, /^MC\w*\.cfg$/);
  const what = mutations ? "mutation" : "configuration";
  for (const a of names) {
    if (a.startsWith("-")) fail(`unknown option ${a}. ${USAGE}.`);
    if (!all.includes(a)) fail(`there is no ${what} ${a} (tla/${mutations ? "mutations/" : ""}${a}.cfg). The ${what}s are ${all.join(", ")}.`);
  }
  for (const k of KNOWN) {
    if (!configs(tlaDir, /^MC\w*\.cfg$/).includes(k.config)) fail(`the known bug "${k.bug}" in tools/tla.mjs is for ${k.config}, and there is no tla/${k.config}.cfg. Fix or remove the entry.`);
  }
  // every configuration's Tier line is read on every run, so that a wrong one fails
  const tiers = new Map(configs(tlaDir, /^MC\w*\.cfg$/).map((name) => [name, tier(name)]));
  checkJava();
  await ensureJar();
  if (!mutations) {
    if (names.length) {
      checkConfigs(names);
      return;
    }
    const left = full ? [] : all.filter((name) => tiers.get(name) === "full");
    if (left.length) console.log(`the local tier: ${left.length} configurations of the full tier are left out (${left.join(", ")}); npm run tla -- --full checks them too`);
    // with no names, the traces too, once every configuration passed
    if (checkConfigs(all.filter((name) => !left.includes(name))) && !(await checkTraces())) process.exitCode = 1;
    return;
  }
  const todo = names.length ? names : all;
  // every mutation runs, so that one run names all the ones that are not caught
  const missed = todo.filter((name) => !checkMutation(name));
  if (missed.length) {
    console.log(`\nnpm run tla -- --mutations: ${missed.length} of ${todo.length} mutations did not break the property they name: ${missed.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log(`\nevery mutation (${todo.length}) broke the property it names`);
  }
}

main().catch((e) => {
  if (!(e instanceof Failure)) throw e;
  console.error(`npm run tla: ${e.message}`);
  process.exitCode = 1;
});
