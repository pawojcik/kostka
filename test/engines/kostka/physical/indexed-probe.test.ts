// IndexedProbeOp without the simulation: a fake ExecContext gives it the build side's
// pieces and a cache, and records the CPU it charges. It builds the index once and
// reuses it from the cache, checks every candidate (range, whole numbers, repeats, at
// most n), keeps only the candidates that satisfy the condition, pads a left join,
// charges the cost model's sort, searches and candidates, and stops when the consumer
// wants no more rows. Also the cost model's searchCost, which it charges per row.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Batch } from "../../../../src/core/batch.ts";
import { COST, exprCost, searchCost, sortCost } from "../../../../src/core/cost.ts";
import { ExtensionError } from "../../../../src/core/errors.ts";
import { Field, type Expr } from "../../../../src/core/expr.ts";
import { callOf, lookupFunction } from "../../../../src/core/functions/index.ts";
import type { Row, Value } from "../../../../src/core/types.ts";
import { OutputBuffer, type PieceRef, type Split } from "../../../../src/engines/kostka/physical/buffer.ts";
import type { Charged, ExecContext } from "../../../../src/engines/kostka/physical/context.ts";
import type { JoinStrategy } from "../../../../src/engines/kostka/physical/join-strategy.ts";
import { Metrics } from "../../../../src/engines/kostka/physical/metrics.ts";
import type { OperatorInstance } from "../../../../src/engines/kostka/physical/operator.ts";
import { IndexedProbeOp } from "../../../../src/engines/kostka/physical/operators/indexed-probe.ts";

// the probe side (t) and the build side (lo, hi)
const t = new Field("e", "t", 1, "int");
const lo = new Field("s", "lo", 2, "int"), hi = new Field("s", "hi", 3, "int");
const call = (name: string, args: Expr[]) => {
  const fn = lookupFunction(name);
  assert.ok(fn, name);
  return callOf(fn, args);
};
// lo <= t AND t < hi
const condition = call("and", [call("<=", [lo.ref(), t.ref()]), call("<", [t.ref(), hi.ref()])]);
const BUILD: Row[] = [[0, 10], [5, 15], [20, 30], [null, 40]];

/** A fake context: the build side in two pieces, a cache shared by the contexts of
 * one worker, and the CPU charged. */
class FakeContext implements ExecContext {
  readonly worker = 0;
  readonly split: Split = { kind: "file", id: 1, pipeline: 1, rows: 0, bytes: 0, label: "f", partition: null, file: { id: 1, path: "f", rowCount: 0, sizeBytes: 0, position: 0, stats: new Map() } };
  readonly pipeline = 1;
  readonly batchRows: number;
  cpuNs = 0;
  readonly notes: string[] = [];
  readonly held = new Map<string, number>();
  readonly cacheMap: Map<string, unknown>;
  readonly pieceRows = new Map<number, Row[]>([[1, BUILD.slice(0, 2)], [2, BUILD.slice(2)]]);
  constructor(cache = new Map<string, unknown>(), batchRows = 1000) {
    this.cacheMap = cache;
    this.batchRows = batchRows;
  }
  cpu(ns: number): void {
    this.cpuNs += ns;
  }
  input(buffer: number, partition: number): readonly PieceRef[] {
    assert.deepEqual([buffer, partition], [0, 0], "the broadcast build buffer's one partition");
    return [1, 2].map((id) => ({ id, buffer, partition, worker: 0, split: id, rows: this.pieceRows.get(id)!.length, bytes: 1 }));
  }
  fetch(piece: PieceRef): readonly Row[] {
    return this.pieceRows.get(piece.id)!;
  }
  cache<T>(_buffer: number, _partition: number, key: string, build: (holdKey: string) => T): { value: T; hit: boolean } {
    if (this.cacheMap.has(key)) return { value: this.cacheMap.get(key) as T, hit: true };
    const value = build(`cache:${key}`);
    this.cacheMap.set(key, value);
    return { value, hit: false };
  }
  hold(key: string, _kind: string, label: string, bytes: number): void {
    assert.match(label, /^P1 index of /);
    this.held.set(key, bytes);
  }
  grow(key: string, bytes: number): void {
    this.held.set(key, bytes);
  }
  note(_op: Charged, text: string): void {
    this.notes.push(text);
  }
  tableBuilt(): void {}
  release(): void {}
  cpuTaken(): void {}
  readStorage(): void {}
  pieces(): readonly PieceRef[] {
    return [];
  }
  store(): PieceRef {
    throw new Error("not used");
  }
  send(): void {}
  filterKeys(): null {
    return null;
  }
  collectedKeys(): void {}
}

/** A strategy whose probe gives what `candidates(row, n)` returns; it counts builds. */
function strategy(candidates: (row: readonly Value[], n: number) => Iterable<unknown>): JoinStrategy<string, readonly (readonly Value[])[]> & { builds: number } {
  return {
    name: "fake", doc: "a test's", builds: 0,
    plan: () => "p",
    build(rows, plan) {
      assert.equal(plan, "p");
      this.builds++;
      return rows;
    },
    probe: (index, row) => candidates(row, index.length) as Iterable<number>,
  };
}

const matching = (row: readonly Value[]) => BUILD.flatMap((b, i) => (b[0] !== null && b[0]! <= row[0]! && row[0]! < b[1]! ? [i] : []));

/** Runs `rows` through an instance of `op`, collecting what it emits. */
function run(op: IndexedProbeOp, rows: Row[], ctx = new FakeContext(), stopAfter = Infinity) {
  const out: Row[] = [];
  let finished = false;
  const sink: OperatorInstance = {
    push: (_ctx, b) => {
      out.push(...b.rows);
      return out.length < stopAfter;
    },
    finish: () => {
      finished = true;
    },
  };
  const me = { id: op.id, metrics: new Metrics() };
  const inst = op.instance(me, sink);
  const more = inst.push(ctx, new Batch([t], rows));
  inst.finish(ctx);
  return { out, more, finished, state: inst.state?.() ?? {}, ctx };
}

const opOf = (s: JoinStrategy, how: "inner" | "left" = "inner") => {
  const op = new IndexedProbeOp(new OutputBuffer(0, "broadcast", 1, [lo, hi], "build side"), s, "p", condition, how, [t], [lo, hi]);
  op.id = "P1.1";
  return op;
};

describe("IndexedProbeOp", () => {
  test("joins each probe row with the candidates that satisfy the condition, in probe's order", () => {
    const { out, more, finished, state } = run(opOf(strategy(matching)), [[7], [25], [99]]);
    assert.deepEqual(out, [[7, 0, 10], [7, 5, 15], [25, 20, 30]]);
    assert.ok(more && finished);
    assert.deepEqual(state, { index: { rows: 4, bytes: state.index && (state.index as { bytes: number }).bytes }, builds: 1, probe_rows: 3, candidates: 3, matches: 3, padded_rows: 0 });
  });

  test("a candidate that does not satisfy the condition never reaches the output", () => {
    // every row is a candidate, the null-bounded one too
    const { out, state } = run(opOf(strategy((_, n) => Array.from({ length: n }, (_x, i) => n - 1 - i))), [[7], [25]]);
    assert.deepEqual(out, [[7, 5, 15], [7, 0, 10], [25, 20, 30]]);
    assert.deepEqual([state.candidates, state.matches], [8, 3]);
  });

  test("a left join pads each probe row with no matching candidate, extra candidates or not", () => {
    const { out, state } = run(opOf(strategy(() => [3, 2]), "left"), [[7], [25]]);
    assert.deepEqual(out, [[7, null, null], [25, 20, 30]]);
    assert.equal(state.padded_rows, 1);
    // an inner join drops it
    assert.deepEqual(run(opOf(strategy(() => [3, 2])), [[7], [25]]).out, [[25, 20, 30]]);
  });

  test("builds the index once: a second split on the worker reuses it from the cache", () => {
    const s = strategy(matching);
    const op = opOf(s);
    const cache = new Map<string, unknown>();
    const first = run(op, [[7]], new FakeContext(cache));
    const second = run(op, [[8]], new FakeContext(cache));
    assert.equal(s.builds, 1);
    assert.deepEqual([first.state.builds, second.state.builds], [1, 0]);
    assert.ok(second.ctx.notes.some((n) => /^reused the cached index of fake \(4 rows\)$/.test(n)), second.ctx.notes.join("; "));
    assert.ok(first.ctx.notes.some((n) => /^built the index of fake: 4 rows, /.test(n)));
    assert.ok([...first.ctx.held.values()][0]! > 0, "memory held for the index");
    assert.equal(second.ctx.held.size, 0, "a hit holds nothing more");
  });

  test("charges the inserts and the sort for the build, a probe and a search per row, a condition per candidate, and the output", () => {
    const n = BUILD.length;
    const built = run(opOf(strategy(matching)), [[7], [25], [99]]);
    const buildNs = n * COST.hashInsert + sortCost(n);
    const probeNs = 3 * (COST.hashProbe + searchCost(n)) + 3 * exprCost(condition) + 3 * COST.joinOutput;
    assert.ok(Math.abs(built.ctx.cpuNs - (buildNs + probeNs)) < 1e-9, `${built.ctx.cpuNs} vs ${buildNs + probeNs}`);
    // the same with the index cached: no build
    const cache = new Map<string, unknown>();
    run(opOf(strategy(matching)), [[1]], new FakeContext(cache));
    const again = run(opOf(strategy(matching)), [[7], [25], [99]], new FakeContext(cache));
    assert.ok(Math.abs(again.ctx.cpuNs - probeNs) < 1e-9, `${again.ctx.cpuNs} vs ${probeNs}`);
  });

  test("emits in batches of at most batchRows, and stops when the consumer wants no more", () => {
    const every = strategy((_, n) => Array.from({ length: n }, (_x, i) => i));
    const ctx = new FakeContext(new Map(), 1);
    const { out, more } = run(opOf(every), [[7], [8], [9]], ctx, 1);
    assert.equal(more, false);
    assert.deepEqual(out, [[7, 0, 10]]);
  });

  describe("refuses a candidate that breaks the contract, naming the strategy", () => {
    const cases: [string, (row: readonly Value[], n: number) => Iterable<unknown>, RegExp][] = [
      ["out of range (n)", (_, n) => [n], /^join strategy fake: probe gave the candidate 4, which is not a position in the build rows: give whole numbers from 0 to 3$/],
      ["out of range (negative)", () => [-1], /gave the candidate -1, which is not a position/],
      ["not a whole number", () => [0.5], /gave the candidate 0.5, which is not a position/],
      ["not a number", () => ["0"], /gave the candidate "0", which is not a position/],
      ["repeated", () => [1, 0, 1], /^join strategy fake: probe gave the candidate 1 twice for one row/],
      ["more than n", (_, n) => [...Array.from({ length: n }, (_x, i) => i), 0], /^join strategy fake: probe gave more than 4 candidates for one row/],
      ["never ending", function* () {
        for (let i = 0; ; i++) yield i;
      }, /^join strategy fake: probe gave more than 4 candidates/],
    ];
    for (const [what, candidates, re] of cases) {
      test(what, () => {
        assert.throws(() => run(opOf(strategy(candidates)), [[7]]), (e) => e instanceof ExtensionError && re.test(e.message), String(re));
      });
    }
    test("a repeat in another probe row is fine", () => {
      assert.deepEqual(run(opOf(strategy(() => [2])), [[25], [26]]).out, [[25, 20, 30], [26, 20, 30]]);
    });
  });

  test("names the extension in its messages when the strategy has one", () => {
    const s = { ...strategy(() => [9]), extension: "mine" };
    assert.throws(() => run(opOf(s), [[7]]), /^ExtensionError: join strategy fake \(extension mine\): probe gave the candidate 9/);
  });

  test("searchCost: log2 n comparisons, none for 0 or 1 rows", () => {
    assert.equal(searchCost(0), 0);
    assert.equal(searchCost(1), 0);
    assert.equal(searchCost(8), 3 * COST.sortCompare);
    assert.equal(searchCost(2), COST.sortCompare);
  });

  test("label, describe and what it reads", () => {
    const op = opOf(strategy(matching), "left");
    assert.equal(op.label(), "IndexedProbe(fake, left)");
    assert.deepEqual(op.describe(), {
      strategy: "fake", doc: "a test's", how: "left", plan: "p", build: `${op.build.name} (broadcast)`,
      condition: condition.display(), build_columns: ["s.lo#2", "s.hi#3"],
    });
    assert.deepEqual(op.reads(), [op.build]);
    assert.deepEqual(op.wholeInputs(), [{ buffer: op.build, per: "all" }]);
    assert.throws(() => new IndexedProbeOp(new OutputBuffer(0, "shuffle", 2, [lo, hi], "b"), strategy(matching), "p", condition, "inner", [t], [lo, hi]),
      /internal error: IndexedProbe reads a broadcast build side, not a shuffle one/);
  });
});

