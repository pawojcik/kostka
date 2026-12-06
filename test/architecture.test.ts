// The layers' boundaries (ADR 0001, criterion 4): no file under src/cluster,
// src/execution, src/api, src/sql or src/storage imports from src/engines, and src/extend
// imports only kostka's public module, src/engines/kostka/engine.ts, for its join
// strategy registry (intermediate-tutorials, task 02).
// The shared layers know engines only through execution/engine.ts; a Database is given
// its engines by whoever makes it (src/node.ts, the workbench's worker). Also: storage
// does not import sql (a layer below it), and kostka's domain does not import the
// cluster (infrastructure): only its adapters, sim.ts and unit-context.ts, do. The
// two engines never import each other, and the Spark-style engine's domain (physical/,
// driver/, executor/) does not import the cluster either: only its sim.ts does (ADR
// 0002, criterion 10). Only the workbench (src/ui) imports src/extend, and extend/
// does not import ui/ (extend-kostka, task 01). The workbench's page does not reach
// the extension loader: only its workers load code (extend-kostka, task 04).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "src");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name)) : /\.tsx?$/.test(d.name) ? [join(dir, d.name)] : []));
}

/** Every module a file imports (static, dynamic and re-exports), resolved to a path. */
function imports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs = [...text.matchAll(/(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s+["']([^"']+)["']/gm)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  return specs.filter((s) => s.startsWith(".")).map((s) => resolve(dirname(file), s));
}

test("the shared layers do not import an engine", () => {
  const engines = join(src, "engines");
  const bad: string[] = [];
  let checked = 0;
  for (const layer of ["cluster", "execution", "api", "sql", "storage", "extend"]) {
    for (const f of files(join(src, layer))) {
      checked++;
      for (const i of imports(f)) {
        if (layer === "extend" && i === KOSTKA_PUBLIC) continue;
        if (i === engines || i.startsWith(engines + "/")) bad.push(`${relative(root, f)} imports ${relative(root, i)}`);
      }
    }
  }
  assert.ok(checked > 25, `checked ${checked} files`);
  assert.deepEqual(bad, []);
});

/** kostka's public module: the one file of an engine that extend/ may import. */
const KOSTKA_PUBLIC = join(src, "engines", "kostka", "engine.ts");

test("extend/ reaches kostka's join strategies through its public module only", () => {
  // intermediate-tutorials, task 02: the hook is kostka's own, so the extension API
  // names kostka's engine, but only through engine.ts, never its files
  const fromExtend = crossings(["extend"], "engines");
  assert.ok(fromExtend.length > 0, "the check sees extend/'s imports of the engine");
  assert.deepEqual(fromExtend.filter((c) => !c.endsWith(" imports src/engines/kostka/engine.ts")), []);
  assert.deepEqual(crossings(["engines"], "extend"), [], "no engine imports extend/");
});

/** Imports from files under `from` (dirs under src/) into `to` (a dir under src/). */
function crossings(from: readonly string[], to: string): string[] {
  const target = join(src, to);
  return from.flatMap((dir) => files(join(src, dir)).flatMap((f) => imports(f).filter((i) => i === target || i.startsWith(target + "/")).map((i) => `${relative(root, f)} imports ${relative(root, i)}`)));
}

test("storage does not import sql", () => {
  assert.deepEqual(crossings(["storage"], "sql"), []);
});

/** The files under src/ outside `allowed` (dirs under src/) that import src/extend/. */
function extendImporters(allowed: readonly string[]): string[] {
  const extend = join(src, "extend");
  const outside = files(src).filter((f) => !allowed.some((d) => f.startsWith(join(src, d) + "/")));
  return outside.flatMap((f) => imports(f).filter((i) => i === extend || i.startsWith(extend + "/")).map((i) => `${relative(root, f)} imports ${relative(root, i)}`));
}

test("only the workbench imports extend/: it sits between api/ and ui/", () => {
  // extend-kostka, task 01: extensions are an outer ring. The domain never imports
  // them; the hooks they use live in the modules they extend.
  assert.deepEqual(extendImporters(["extend", "ui"]), []);
  assert.deepEqual(crossings(["extend"], "ui"), [], "extend/ does not import the layer below it");
  assert.ok(crossings(["extend"], "core").length > 0, "the check sees extend/'s imports");
});

/** Every module `entry` reaches through imports that stay in a bundle: `import type`
 * and `export type` are left out, since they are erased. */
function reached(entry: string): Set<string> {
  const seen = new Set<string>();
  const todo = [entry];
  for (let f = todo.pop(); f !== undefined; f = todo.pop()) {
    if (seen.has(f)) continue;
    seen.add(f);
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/^(?:import|export)\s+(type\s)?[^'"]*?from\s*["']([^"']+)["']|^import\s+["']([^"']+)["']/gm)) {
      const spec = m[2] ?? m[3] ?? "";
      if (m[1] === undefined && spec.startsWith(".")) todo.push(resolve(dirname(f), spec));
    }
  }
  return seen;
}

test("the workbench's page does not bundle the loader: only the workers load code", () => {
  // extend-kostka, task 04: the page imports the tutorials (their steps and the
  // names of their checks) and the API's docs, but not the loader, which would
  // bring in sucrase.
  const loader = [join(src, "extend/load.ts"), join(src, "extend/extension.ts")];
  const page = reached(join(src, "ui/main.tsx"));
  assert.deepEqual(loader.filter((f) => page.has(f)).map((f) => relative(root, f)), []);
  assert.ok(page.has(join(src, "extend/tutorials/index.ts")), "the check sees the page's imports of extend/");
  assert.ok(reached(join(src, "ui/check-worker.ts")).has(join(src, "extend/load.ts")), "the check sees the check worker reach the loader");
});

test("kostka's domain does not import the cluster", () => {
  assert.deepEqual(crossings(["engines/kostka/coordinator", "engines/kostka/worker", "engines/kostka/physical"], "cluster"), []);
  assert.ok(crossings(["engines/kostka"], "cluster").length > 0, "its adapters do: the check sees them");
});

test("the check sees an import of an engine", () => {
  const f = join(src, "node.ts");
  assert.ok(imports(f).some((i) => i.startsWith(join(src, "engines"))), "src/node.ts imports src/engines/index.ts");
});

test("the engines do not import each other", () => {
  assert.deepEqual(crossings(["engines/spark"], "engines/kostka"), []);
  assert.deepEqual(crossings(["engines/kostka"], "engines/spark"), []);
  assert.ok(crossings(["engines/spark"], "core").length > 0, "the check sees the Spark-style engine's imports");
});

test("the Spark-style engine's domain does not import the cluster", () => {
  assert.deepEqual(crossings(["engines/spark/physical", "engines/spark/driver", "engines/spark/executor"], "cluster"), []);
  assert.ok(crossings(["engines/spark"], "cluster").length > 0, "its adapter does: the check sees it");
});

test("only the cluster builds nodes: no file under src/ outside src/cluster/ calls new Node(", () => {
  // nodes-as-machines, task 03: the cluster (cluster/cluster.ts) builds the machines
  // once, before any engine starts; an engine is given them.
  const cluster = join(src, "cluster");
  const bad = files(src).filter((f) => !f.startsWith(cluster + "/") && /\bnew Node\(/.test(readFileSync(f, "utf8"))).map((f) => relative(root, f));
  assert.deepEqual(bad, []);
  assert.ok(files(cluster).some((f) => /\bnew Node\(/.test(readFileSync(f, "utf8"))), "the cluster does: the check sees it");
});

test("both engines get their kernels from core", () => {
  // ADR 0002, criterion 9: the hash table, the accumulators, the row order, the
  // batch and the history live in core/, once. Each engine's operators import them
  // from there, and no engine keeps a copy of its own.
  const core = (k: string) => join(src, "core", `${k}.ts`);
  const hashTable = core("hash-table"), accumulators = core("accumulators"), rowOrder = core("row-order");
  const batch = core("batch"), history = core("history");
  const uses: Record<string, readonly string[]> = {
    "engines/kostka/physical/operators/join.ts": [hashTable, batch],
    "engines/kostka/physical/operators/aggregate.ts": [accumulators, batch],
    "engines/kostka/physical/operators/sort.ts": [rowOrder, batch],
    "engines/kostka/coordinator/state.ts": [history],
    "engines/spark/physical/operators/join.ts": [hashTable, rowOrder, batch],
    "engines/spark/physical/operators/aggregate.ts": [accumulators, batch],
    "engines/spark/physical/operators/sort.ts": [rowOrder, batch],
    "engines/spark/driver/dag-scheduler.ts": [history],
  };
  for (const [file, needed] of Object.entries(uses)) {
    const got = imports(join(src, file));
    for (const k of needed) assert.ok(got.includes(k), `${file} imports ${relative(root, k)}`);
  }
  const copies = files(join(src, "engines")).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bclass\s+(HashTable|AggLayout|TopK|Batch|History)\b/g)].map((m) => `${relative(root, f)} declares ${m[1]}`));
  assert.deepEqual(copies, []);
});

/** The engine words the cluster must not use (nodes-as-machines, task 04): kostka's
 * and Spark's runners and units of work. Whole words, any case. */
const ENGINE_WORDS = /\b(workers?|executors?|slots?|coordinators?|drivers?|pipelines?|stages?|splits?)\b/gi;

/** Each engine word in `text`, with its line number. */
function engineWords(text: string): string[] {
  return text.split("\n").flatMap((line, i) => [...line.matchAll(ENGINE_WORDS)].map((m) => `${i + 1}: ${m[0]}`));
}

test("the cluster names no engine concept: no engine word in its code, comments or messages", () => {
  // nodes-as-machines, task 04: a node is a machine; what runs on it is the engine's.
  // (Its imports of src/engines are refused by "the shared layers do not import an
  // engine", above.)
  const cluster = files(join(src, "cluster"));
  assert.ok(cluster.length >= 7, `checked ${cluster.length} files`);
  const bad = cluster.flatMap((f) => engineWords(readFileSync(f, "utf8")).map((w) => `${relative(root, f)}:${w}`));
  assert.deepEqual(bad, []);
});

test("the check sees an engine word", () => {
  assert.deepEqual(engineWords("// a thread per Worker\nconst slot = 1; // Splits\nsplitRows"), ["1: Worker", "2: slot", "2: Splits"]);
  assert.ok(engineWords(readFileSync(join(src, "engines", "kostka", "worker", "worker.ts"), "utf8")).length > 0, "kostka's worker is full of them");
});
