// kostka's worker reads ahead the input of its queued splits (engines/kostka/worker/
// worker.ts, "Prefetch"). As a domain object, with fake ports: it prefetches the
// splits in the order they arrived, each once, reading a data file's bytes and the
// pieces on other nodes, not its own pieces nor a build side whose hash table it has
// cached, and not what has no room in memory or on disk; a piece whose node is gone
// is left for the split; `copiesOf` lists the pieces of a stopped worker that queued
// splits read, with the copy each holds, and `copyUsable` says a copy read before the
// stop stands in for its piece. On the simulated cluster: with memory too small for the
// next split's input, its prefetch goes to the node's disk and the split reads it
// from there; with the disk too small as well, the prefetch is dropped and the split
// reads its input itself; the rows are the same. The Workers state shows a queued
// split's prefetch as reading while it ends later than the step, and as read after.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { Database } from "../../../../src/api/database.ts";
import type { Execution } from "../../../../src/execution/engine.ts";
import { SimExecution } from "../../../../src/engines/kostka/sim.ts";
import type { PieceRef } from "../../../../src/engines/kostka/physical/buffer.ts";
import { PieceLostError, type Assigned } from "../../../../src/engines/kostka/protocol.ts";
import { WorkerNode, copyUsable, type PrefetchContext } from "../../../../src/engines/kostka/worker/worker.ts";
import { tables } from "../../../helpers/db.ts";

let db: Database;
before(async () => {
  db = await tables({
    f: { columns: [["k", "int"], ["v", "float"], ["s", "string"]], rows: Array.from({ length: 4000 }, (_, i) => [i % 500, i * 0.5, `s${i % 13}`]) },
    d: { columns: [["k", "int"], ["name", "string"]], rows: Array.from({ length: 500 }, (_, i) => [i, `name-${i}`]) },
  }, 250);
});

function kostka(e: Execution): SimExecution {
  assert.ok(e instanceof SimExecution, "a kostka execution");
  return e;
}

/** A prefetch context that records what the worker read, a ns per thing it does. */
function fakeContext(lost: ReadonlySet<number> = new Set()) {
  const calls: string[] = [];
  let cursor = 0;
  const ctx: PrefetchContext = {
    get cursor() { return cursor; },
    readStorage(bytes) { calls.push(`storage ${bytes}`); cursor++; },
    fetch(ref) {
      if (lost.has(ref.worker)) throw new PieceLostError(ref);
      calls.push(`piece ${ref.id} of W${ref.worker}`);
      cursor++;
      return [[ref.id]];
    },
    spillWrite(bytes) { calls.push(`disk ${bytes}`); cursor++; },
    end: () => cursor,
  };
  return { ctx, calls };
}

describe("kostka's worker: prefetch, with fake ports", () => {
  /** W0 of a broadcast join on 2 nodes, with its node's memory `memoryMB` and disk
   * `diskMB`, and two splits of the probe pipeline: each reads a data file, and the
   * build side whole, whose pieces are one on W0 and one on W1. */
  function setup(memoryMB = 2, diskMB = 16, lost: ReadonlySet<number> = new Set(), stream: (piece: (id: number, worker: number) => PieceRef) => PieceRef[] = () => []) {
    const e = kostka(db.compile("select count(*) from f join d on f.k = d.k", { cluster: { nodes: 2, memoryMB, diskMB }, settings: { joinStrategy: "broadcast" } }).start());
    const probe = e.plan.pipelines.find((p) => p.chain.some((op) => op.wholeInputs().length > 0));
    assert.ok(probe, "the probe pipeline reads the build side whole");
    const r = probe.source.reading();
    assert.ok(r.kind === "files" && r.files.length >= 2);
    const build = probe.chain.flatMap((op) => op.wholeInputs())[0]!.buffer.index;
    const piece = (id: number, worker: number): PieceRef => ({ id, buffer: build, partition: 0, worker, split: id, rows: 1, bytes: 100 });
    const assigned = (i: number): Assigned => ({
      split: { kind: "file", id: 10 + i, pipeline: probe.index, rows: 250, bytes: 1000, label: `file ${i}`, file: r.files[i]!, partition: null },
      attempt: 1, pieces: stream(piece), inputs: [{ buffer: build, partition: 0, pieces: [piece(1, 0), piece(2, 1)] }],
    });
    const fake = fakeContext(lost);
    let prefetches = 0;
    const ports = {
      begin: () => assert.fail("no split runs"),
      prefetch: () => { prefetches++; return fake.ctx; },
      instrument: (_: unknown, i: never) => i,
      instrumentSource: (_: unknown, i: never) => i,
    };
    const node = e.cluster.nodes[0]!;
    const w = new WorkerNode(0, e.plan, ports, { memory: node.memory, disk: node.diskSpace, blocks: node.blocks }, node.memory.capacity, 4);
    w.handle({ type: "AddSplits", worker: 0, pipeline: probe.index, splits: [assigned(0), assigned(1)], filters: [] }, 0);
    const fileBytes = (i: number) => r.bytes(r.files[i]!);
    return { w, calls: fake.calls, build, fileBytes, prefetches: () => prefetches };
  }

  test("oldest split first, each once: its data file and the pieces on other nodes, held as prefetched blocks", () => {
    const { w, calls, fileBytes } = setup();
    const first = w.next();
    assert.ok(first && w.nextPrefetch() === first, "the split that arrived first");
    w.prefetch(first, 0);
    assert.deepEqual(calls, [`storage ${fileBytes(0)}`, "piece 2 of W1"], "not the piece on its own node");
    assert.equal(first.prefetch?.file?.bytes, fileBytes(0));
    assert.deepEqual([...first.prefetch!.pieces.keys()], ["W1:2"]);
    assert.deepEqual(first.prefetch!.pieces.get("W1:2")!.rows, [[2]], "a copy of the piece's rows");
    assert.equal(first.prefetch!.end, 2);
    const held = w.memory.state().memory.held;
    assert.deepEqual(held.map((g) => [g.kind, g.count, g.bytes]), [["prefetch", 2, fileBytes(0) + 100]]);
    assert.throws(() => w.prefetch(first, 2), /prefetches split 10 twice/);
    const second = w.nextPrefetch();
    assert.ok(second && second !== first);
    w.prefetch(second, 2);
    assert.equal(w.nextPrefetch(), null, "every queued split is prefetched");
    // the frame shows each queued split's prefetch
    const st = w.state().queued[0]!.splits;
    assert.deepEqual(st.map((s) => s.prefetch && [s.prefetch.memory, s.prefetch.disk, s.prefetch.dropped]), [[fileBytes(0) + 100, 0, 0], [fileBytes(1) + 100, 0, 0]]);
  });

  test("copiesOf: the pieces on a stopped worker's node that queued splits read, with the copy each holds", () => {
    // each split also reads pieces 3 (on W1) and 4 (on W2) as a stream
    const { w, build } = setup(2, 16, new Set(), (piece) => [piece(3, 1), piece(4, 2)]);
    const first = w.nextPrefetch();
    assert.ok(first);
    w.prefetch(first, 0);
    // the memory manager drops the copy of piece 2 to make room
    const two = first.prefetch?.pieces.get("W1:2");
    assert.ok(two);
    two.dropped = true;
    const of1 = () => w.copiesOf(1).map((c) => [c.split, c.attempt, c.ref.id, c.copy ? c.copy.rows : null]);
    // only W1's pieces: not piece 1 (its own) nor piece 4 (W2's); the second split is
    // not prefetched yet
    assert.deepEqual(of1(), [[10, 1, 3, [[3]]], [10, 1, 2, null], [11, 1, 3, null], [11, 1, 2, null]]);
    assert.deepEqual(w.copiesOf(2).map((c) => [c.split, c.ref.id, c.copy !== null]), [[10, 4, true], [11, 4, false]]);
    // with the build side's hash table in the cache, its pieces are not read: left out
    w.cache.set("hash:x:p0", { buffer: build, partition: 0, key: "hash:x:p0", value: null, holdKey: "cache:hash:x:p0", readyAt: 0, hits: 0 });
    assert.deepEqual(of1(), [[10, 1, 3, [[3]]], [11, 1, 3, null]]);
    assert.throws(() => w.copiesOf(0), /W0 reads its own pieces on its own node/);
  });

  test("copyUsable: a copy stands in for its piece if the piece's node is up, or stopped after the copy was read", () => {
    const copy = { bytes: 1, rows: [], readAt: 5, readyAt: 5, spilled: false, dropped: false };
    assert.equal(copyUsable(copy, null), true);
    assert.equal(copyUsable(copy, 5), true, "read at the moment it stopped");
    assert.equal(copyUsable(copy, 9), true);
    assert.equal(copyUsable(copy, 4), false, "it stopped before the read: the read never happened");
  });

  test("a build side whose hash table is in the cache is not read ahead", () => {
    const { w, calls, build, fileBytes } = setup();
    w.cache.set("hash:x:p0", { buffer: build, partition: 0, key: "hash:x:p0", value: null, holdKey: "cache:hash:x:p0", readyAt: 0, hits: 0 });
    const first = w.nextPrefetch()!;
    w.prefetch(first, 0);
    assert.deepEqual(calls, [`storage ${fileBytes(0)}`]);
    // a table of another partition is not that one
    w.cache.clear();
    w.cache.set("hash:x:p1", { buffer: build, partition: 1, key: "hash:x:p1", value: null, holdKey: "cache:hash:x:p1", readyAt: 0, hits: 0 });
    w.prefetch(w.nextPrefetch()!, 2);
    assert.deepEqual(calls.slice(1), [`storage ${fileBytes(1)}`, "piece 2 of W1"]);
  });

  test("with no room in memory it goes to disk; with no room on disk either it reads nothing", () => {
    // memory for neither part: both go to disk, and the prefetch pays for writing them
    const small = setup(0.00005);
    const a = small.w.nextPrefetch()!;
    small.w.prefetch(a, 0);
    assert.deepEqual(small.calls, [`storage ${small.fileBytes(0)}`, `disk ${small.fileBytes(0)}`, "piece 2 of W1", "disk 100"]);
    assert.ok(a.prefetch!.file!.spilled);
    assert.equal(a.prefetch!.file!.readyAt, a.prefetch!.file!.readAt + 1, "ready once written to disk");
    // nor on disk: nothing is read, and the split will read its input itself
    const none = setup(0.00005, 0.00005);
    const b = none.w.nextPrefetch()!;
    none.w.prefetch(b, 0);
    assert.deepEqual(none.calls, []);
    assert.equal(b.prefetch!.file, null);
    assert.equal(b.prefetch!.skipped, 2);
    assert.equal(none.prefetches(), 1, "it still ran, and is not offered again");
    assert.notEqual(none.w.nextPrefetch(), b);
  });

  test("a piece whose node is gone is not prefetched: the split reads it, and fails then", () => {
    const { w, calls, fileBytes } = setup(2, 16, new Set([1]));
    const first = w.nextPrefetch()!;
    w.prefetch(first, 0);
    assert.deepEqual(calls, [`storage ${fileBytes(0)}`]);
    assert.equal(first.prefetch!.pieces.size, 0);
    assert.equal(first.prefetch!.skipped, 1);
  });
});

describe("kostka's worker: prefetch on the simulated cluster, short of memory and disk", () => {
  const sql = "select sum(v), count(*) from f";
  const options = (memoryMB: number, diskMB: number) => ({ cluster: { nodes: 1, cpu: "model" as const, io: "fast", memoryMB, diskMB } });
  const key = (rows: readonly unknown[][]) => rows.map((r) => JSON.stringify(r)).sort().join("\n");
  const kinds = (u: { segments: readonly (readonly [string, number, number])[] }) => new Set(u.segments.map(([k]) => k));

  test("memory too small for the next split's input: its prefetch goes to the node's disk, and the split reads it from there", async () => {
    const want = key(await db.compile(sql, options(2, 16)).start().run());
    const e = kostka(db.compile(sql, options(0.0005, 16)).start());
    assert.equal(key(await e.run()), want, "the same rows");
    const st = e.state() as any;
    const prefetches = st.units.filter((u: any) => u.prefetch);
    assert.ok(prefetches.length > 0);
    assert.ok(prefetches.every((p: any) => kinds(p).has("storage") && kinds(p).has("spill_write")), "each read the file, and wrote it to disk");
    // the scan's splits that were prefetched read it from the disk, not from storage
    const scans = st.units.filter((u: any) => !u.prefetch && u.pipeline === 0);
    const read = scans.filter((u: any) => prefetches.some((p: any) => p.split === u.split && p.attempt === u.attempt));
    assert.ok(read.length > 0);
    for (const u of read) assert.ok(kinds(u).has("spill_read") && !kinds(u).has("storage"), `split ${u.split} read its prefetched file from disk`);
  });

  test("disk too small as well: the prefetch is dropped, and the split reads its input when it starts", async () => {
    const want = key(await db.compile(sql, options(2, 16)).start().run());
    const e = kostka(db.compile(sql, options(0.0005, 0.0005)).start());
    assert.equal(key(await e.run()), want, "the same rows");
    const st = e.state() as any;
    const prefetches = st.units.filter((u: any) => u.prefetch);
    assert.ok(prefetches.length > 0, "the worker tried");
    assert.ok(prefetches.every((p: any) => p.segments.length === 0), "and read nothing: there was no room for it");
    const scans = st.units.filter((u: any) => !u.prefetch && u.pipeline === 0);
    assert.ok(scans.length > 1 && scans.every((u: any) => kinds(u).has("storage") && !kinds(u).has("spill_read")), "every split read its file from storage");
    // a step in the middle shows a queued split whose prefetch kept nothing
    const dropped = e.events.some((x) => (e.state(x.seq) as any).workers[0].queued.some((q: any) => q.splits.some((s: any) => s.prefetch && s.prefetch.dropped > 0 && s.prefetch.memory + s.prefetch.disk === 0)));
    assert.ok(dropped, "the Workers view shows a prefetch that kept nothing");
  });
});

describe("kostka's worker: the Workers state shows a queued split's prefetch", () => {
  // A prefetch is shown reading at a step while it ends later than the step. (A
  // process step is left out: it is shown at its split's start, but its `ms` is the
  // end.)
  type Seen = { reading: boolean; end_ms: number; step_ms: number };
  const seen = (e: SimExecution): Seen[] => e.events.filter((x) => x.kind !== "process").flatMap((x) =>
    (e.state(x.seq) as any).workers.flatMap((w: any) => w.queued.flatMap((q: any) => q.splits.filter((s: any) => s.prefetch)
      .map((s: any): Seen => ({ reading: s.prefetch.reading, end_ms: s.prefetch.end_ms, step_ms: x.ms })))));
  const check = (xs: Seen[]) => {
    for (const x of xs) assert.equal(x.reading, x.end_ms > x.step_ms, `a prefetch that ends at ${x.end_ms} ms, at a step at ${x.step_ms} ms`);
  };

  test("reading while its IO runs: small splits over cloud IO wait for it", async () => {
    const e = kostka(db.compile("select sum(v), count(*) from f", { cluster: { nodes: 1, cpu: "model", io: "cloud" } }).start());
    await e.run();
    const xs = seen(e);
    assert.ok(xs.some((x) => x.reading), "a queued split's prefetch is shown reading");
    check(xs);
  });

  test("read once it ended: big splits with much CPU work give it time", async () => {
    const big = await tables({ g: { columns: [["k", "int"], ["v", "int"]], rows: Array.from({ length: 12000 }, (_, i) => [i % 7, i]) } }, 4000);
    const sums = Array.from({ length: 40 }, (_, i) => `sum(v * ${i + 1} + k)`).join(", ");
    const e = kostka(big.compile(`select k, ${sums} from g group by k`, { cluster: { nodes: 1, cpu: "model", io: "fast" } }).start());
    await e.run();
    const xs = seen(e);
    assert.ok(xs.some((x) => !x.reading), "a queued split's prefetch is shown read");
    check(xs);
  });
});
