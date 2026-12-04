// kostka's worker memory manager (engines/kostka/worker/memory.ts), with fake
// accounts and no cluster: blocks spill to disk oldest first to make room, a block
// that still doesn't fit goes straight to disk, state that doesn't fit fails with
// OutOfMemoryError ending in the advice it was held with, a full disk is the disk's
// OutOfDiskError, the node's accounts always hold exactly what the manager holds,
// and two splits running at once share it, one failing alone. Prefetched blocks go
// into memory only if they fit without spilling anything, else to disk, else
// nowhere; state pushes them to disk before pieces, or drops them if the disk is
// full; and a piece drops them from a full disk rather than fail.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OutOfDiskError, OutOfMemoryError } from "../../../../src/core/errors.ts";
import { WorkerMemory, type NodeAccount, type PrefetchedBlock, type SpillSink, type SpillableBlock } from "../../../../src/engines/kostka/worker/memory.ts";

/** An account that records what is reserved, and refuses what doesn't fit. */
function account(capacity: number, kind: "memory" | "disk" = "memory") {
  const a = {
    node: 0, used: 0,
    get free() { return capacity - a.used; },
    reserve(bytes: number, what: string, advice: string) {
      if (a.used + bytes > capacity) throw (kind === "memory" ? new OutOfMemoryError(`node 0 ran out of memory: ${what}. ${advice}`) : new OutOfDiskError(`node 0 ran out of disk: ${what}. ${advice}`));
      a.used += bytes;
    },
    release(bytes: number) { a.used -= bytes; },
  };
  return a satisfies NodeAccount;
}

/** A split that records what it wrote to disk. */
const sink = () => {
  const s = { written: [] as number[], spillWrite(b: number) { s.written.push(b); } };
  return s satisfies SpillSink;
};

const block = (bytes: number): SpillableBlock => ({ bytes, spilled: false });

/** A manager with a share of `share` bytes, on a node with that much memory. */
function manager(share: number, disk = Infinity) {
  const memory = account(share), space = account(disk, "disk");
  return { m: new WorkerMemory("W0", share, memory, space), memory, disk: space };
}

describe("kostka's worker memory manager", () => {
  test("holds and releases, keeps its peak, and the node's memory holds the same bytes", () => {
    const { m, memory } = manager(100);
    m.hold(sink(), "a", "hash", "a hash table", 60, null, "advice");
    assert.ok(m.has("a"));
    assert.equal(memory.used, 60);
    m.release("a");
    assert.equal(memory.used, 0);
    assert.equal(m.state().memory.peak, 60);
    assert.throws(() => { m.hold(sink(), "b", "hash", "b", 1, null, ""); m.hold(sink(), "b", "hash", "b", 1, null, ""); }, /already holds b/);
  });

  test("spills blocks oldest first to make room, and the split pays for it", () => {
    const { m, memory, disk } = manager(100);
    const b1 = block(40), b2 = block(40);
    const s = sink();
    m.hold(s, "b1", "output", "P0 output B0", 40, b1, "");
    m.hold(s, "b2", "output", "P0 output B0", 40, b2, "");
    m.hold(s, "h", "hash", "a hash table", 50, null, "");
    assert.ok(b1.spilled && !b2.spilled, "the oldest block spilled, and only it");
    assert.deepEqual(s.written, [40]);
    assert.equal(memory.used, 90);
    assert.equal(disk.used, 40);
    assert.equal(m.state().spills, 1);
    m.release("b1");
    assert.equal(disk.used, 0);
  });

  test("a block that still doesn't fit goes straight to disk", () => {
    const { m, memory, disk } = manager(10);
    const b = block(50);
    const s = sink();
    m.hold(s, "b", "output", "P0 output B0", 50, b, "");
    assert.ok(b.spilled);
    assert.deepEqual(s.written, [50]);
    assert.equal(memory.used, 0);
    assert.equal(disk.used, 50);
  });

  test("state that cannot spill and doesn't fit: OutOfMemoryError naming the worker and its node, ending with kostka's advice", () => {
    const { m, memory } = manager(100);
    m.hold(sink(), "b", "output", "P0 output B0", 30, block(30), "");
    assert.throws(() => m.hold(sink(), "h", "hash", "a hash table", 200, null, "Give the workers more memory."),
      (e: Error) => e instanceof OutOfMemoryError
        && e.message.startsWith("W0 (on node 0) ran out of memory: a hash table needs")
        && e.message.endsWith("Give the workers more memory."));
    assert.equal(memory.used, 0, "the block spilled trying to make room; the hash table was not held");
    assert.ok(!m.has("h"));
  });

  test("two splits running at once share it: the state of one that doesn't fit fails that split alone", () => {
    const { m, memory, disk } = manager(100);
    // split a (core 0) holds a hash table and a block; split b (core 1) holds groups
    const a = sink(), b = sink();
    const piece = block(20);
    m.hold(a, "a:hash", "hash", "P1 hash table", 40, null, "");
    m.hold(a, "a:piece", "output", "P1 output B2", 20, piece, "");
    m.hold(b, "b:groups", "groups", "P2 groups", 10, null, "");
    // b's groups grow past what is left, even with a's piece spilled: b fails
    assert.throws(() => m.grow(b, "b:groups", 70), (e: Error) => e instanceof OutOfMemoryError && /P2 groups needs/.test(e.message));
    assert.ok(piece.spilled, "the piece spilled trying to make room");
    assert.deepEqual(b.written, [20], "b, which needed the room, paid for the spill");
    assert.deepEqual(a.written, [], "a wrote nothing to disk");
    // a's state is untouched, and a can go on: grow it and release it
    assert.ok(m.has("a:hash") && m.has("a:piece"));
    assert.ok(!m.has("b:groups"), "b's groups are no longer held");
    m.grow(a, "a:hash", 80);
    assert.equal(memory.used, 80);
    m.release("a:hash");
    m.release("a:piece");
    assert.equal(memory.used + disk.used, 0, "nothing is left");
  });

  test("its share, not only the node's memory, limits what it holds", () => {
    const memory = account(1000), m = new WorkerMemory("W1", 100, memory, account(Infinity, "disk"));
    assert.throws(() => m.hold(sink(), "h", "hash", "a hash table", 150, null, "advice"), OutOfMemoryError);
    assert.equal(memory.used, 0);
  });

  test("the node's memory can have less free than the worker's share: that is the limit, and blocks spill to meet it", () => {
    const KB = 1024;
    const memory = account(60 * KB), disk = account(Infinity, "disk"), m = new WorkerMemory("W0", 100 * KB, memory, disk);
    assert.throws(() => m.hold(sink(), "h", "hash", "a hash table", 80 * KB, null, "advice"),
      (e: Error) => e instanceof OutOfMemoryError && e.message.includes("a hash table needs 80 KB, but only 60 KB of its 100 KB are free"));
    assert.equal(memory.used, 0);
    const b = block(30 * KB);
    m.hold(sink(), "b", "output", "P0 output B0", 30 * KB, b, "");
    m.hold(sink(), "g", "groups", "groups", 50 * KB, null, "");
    assert.ok(b.spilled, "30 + 50 KB fit the share of 100 but not the node's 60: the block spilled");
    assert.equal(memory.used, 50 * KB);
    assert.equal(disk.used, 30 * KB);
  });

  test("a full disk: the disk's OutOfDiskError, ending with the disk advice", () => {
    const { m, disk } = manager(10, 20);
    assert.throws(() => m.hold(sink(), "b", "output", "P0 output B0", 50, block(50), ""),
      (e: Error) => e instanceof OutOfDiskError && /spilling P0 output B0/.test(e.message) && e.message.endsWith("Give the nodes more memory or disk."));
    assert.ok(!m.has("b"));
    assert.equal(disk.used, 0);
  });

  test("grow: a held state gets bigger, spilling blocks if it must", () => {
    const { m, memory } = manager(100);
    const b = block(50);
    m.hold(sink(), "b", "output", "P0 output B0", 50, b, "");
    m.hold(sink(), "g", "groups", "groups", 20, null, "");
    m.grow(sink(), "g", 60);
    assert.ok(b.spilled);
    assert.equal(memory.used, 60);
    assert.equal(m.state().memory.used, 60);
  });

  test("state(): what is held, grouped by label, as plain data", () => {
    const { m } = manager(100);
    m.hold(sink(), "x", "output", "B0", 10, block(10), "");
    m.hold(sink(), "y", "output", "B0", 15, block(15), "");
    m.hold(sink(), "z", "hash", "a hash table", 5, null, "");
    const st = m.state();
    assert.deepEqual(st.memory.held, [{ kind: "output", label: "B0", bytes: 25, count: 2 }, { kind: "hash", label: "a hash table", bytes: 5, count: 1 }]);
    assert.deepEqual(st.memory.items, st.memory.held);
    assert.equal(st.memory.used, 30);
    assert.equal(st.memory.share, 100);
    assert.deepEqual(structuredClone(st), st);
  });
});

describe("kostka's worker memory manager: prefetched blocks", () => {
  const prefetched = (bytes: number): PrefetchedBlock => ({ bytes, spilled: false, dropped: false });

  test("a prefetch goes into memory only if it fits without spilling anything, else to disk, else nowhere (and never throws)", () => {
    const { m, memory, disk } = manager(100, 50);
    const piece = block(70);
    m.hold(sink(), "piece", "output", "P0 output B0", 70, piece, "");
    // 30 bytes are free: a prefetch of 20 goes into memory
    const a = prefetched(20), s = sink();
    assert.equal(m.wherePrefetch(20), "memory");
    assert.equal(m.holdPrefetch(s, "a", "P1 prefetched input", a), "memory");
    assert.ok(!a.spilled && !a.dropped);
    // 10 are free: a prefetch of 40 does not spill the piece; it goes to disk, and the
    // prefetch pays for writing it
    const b = prefetched(40);
    assert.equal(m.wherePrefetch(40), "disk");
    assert.equal(m.holdPrefetch(s, "b", "P1 prefetched input", b), "disk");
    assert.ok(b.spilled && !piece.spilled, "the prefetch went to disk; the piece stayed in memory");
    assert.deepEqual(s.written, [40]);
    // 10 free in memory and 10 on disk: a prefetch of 30 fits nowhere, and is not held
    const c = prefetched(30);
    assert.equal(m.wherePrefetch(30), "dropped");
    assert.equal(m.holdPrefetch(s, "c", "P1 prefetched input", c), "dropped");
    assert.ok(c.dropped && !m.has("c"));
    assert.deepEqual(s.written, [40], "nothing more was written");
    assert.equal(memory.used, 90);
    assert.equal(disk.used, 40);
    assert.deepEqual(m.state().memory.held.map((g) => g.kind), ["output", "prefetch"]);
    assert.deepEqual(m.state().disk.held, [{ kind: "prefetch", label: "P1 prefetched input", bytes: 40, count: 1 }]);
  });

  test("a running split's state that needs memory pushes prefetched blocks to disk before pieces, though the pieces are older", () => {
    const { m, memory, disk } = manager(100);
    const piece = block(40), pre = prefetched(40);
    m.hold(sink(), "piece", "output", "P0 output B0", 40, piece, "");
    m.holdPrefetch(sink(), "pre", "P1 prefetched input", pre);
    // a hash table of 50 needs 30 more than is free: one block must go
    const s = sink();
    m.hold(s, "h", "hash", "P1 hash table", 50, null, "");
    assert.ok(pre.spilled && !pre.dropped, "the prefetched block went to disk");
    assert.ok(!piece.spilled, "the piece, held first, stayed in memory");
    assert.deepEqual(s.written, [40], "the split that needed the room paid for the spill");
    assert.equal(memory.used, 90);
    assert.equal(disk.used, 40);
    // more state: now the piece spills too
    m.hold(s, "g", "groups", "P1 groups", 50, null, "");
    assert.ok(piece.spilled);
    assert.equal(m.state().spills, 2);
  });

  test("a prefetched block that must leave memory and has no room on disk is dropped, not an OutOfDiskError", () => {
    const { m, memory, disk } = manager(100, 30);
    const pre = prefetched(60);
    assert.equal(m.holdPrefetch(sink(), "pre", "P1 prefetched input", pre), "memory");
    m.hold(sink(), "h", "hash", "P1 hash table", 70, null, "");
    assert.ok(pre.dropped && !pre.spilled && !m.has("pre"), "dropped: its split reads that input itself");
    assert.equal(memory.used, 70);
    assert.equal(disk.used, 0);
    assert.equal(m.state().dropped, 1);
    // releasing it when its split ends is harmless
    m.release("pre");
    assert.equal(memory.used, 70);
  });

  test("a piece that must go to a full disk drops the prefetched blocks there first, oldest first", () => {
    const { m, disk } = manager(10, 100);
    const old = prefetched(50), young = prefetched(40);
    assert.equal(m.holdPrefetch(sink(), "old", "P1 prefetched input", old), "disk");
    assert.equal(m.holdPrefetch(sink(), "young", "P1 prefetched input", young), "disk");
    assert.equal(disk.used, 90);
    const piece = block(30), s = sink();
    m.hold(s, "piece", "output", "P0 output B0", 30, piece, "");
    assert.ok(piece.spilled);
    assert.ok(old.dropped && !young.dropped, "only the oldest had to go");
    assert.equal(disk.used, 70);
    assert.deepEqual(s.written, [30]);
    // a piece too big for the disk even with every prefetch dropped: OutOfDiskError,
    // and the prefetch on disk is kept, since dropping it would not have helped
    assert.throws(() => m.hold(sink(), "big", "output", "P0 output B0", 200, block(200), ""), OutOfDiskError);
    assert.ok(!young.dropped, "a prefetch is not dropped for a piece that can't fit anyway");
    assert.equal(disk.used, 70);
  });

  test("a prefetched block cannot grow, and a key is held once", () => {
    const { m } = manager(100);
    m.holdPrefetch(sink(), "pre", "P1 prefetched input", prefetched(10));
    assert.throws(() => m.grow(sink(), "pre", 20), /cannot grow pre: it is a prefetched block/);
    assert.throws(() => m.holdPrefetch(sink(), "pre", "P1 prefetched input", prefetched(10)), /already holds pre/);
  });
});
