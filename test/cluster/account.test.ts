// A node's memory and disk space as accounts (cluster/account.ts), with no engine:
// they reserve and free bytes, keep their peak, and refuse a reservation that doesn't
// fit with OutOfMemoryError or OutOfDiskError, naming the node, the bytes needed and
// the bytes free and ending with the caller's advice, without reserving anything.
// Nothing spills: there is nothing in an account to spill.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OutOfDiskError, OutOfMemoryError } from "../../src/core/errors.ts";
import { Account } from "../../src/cluster/account.ts";
import { Cluster } from "../../src/cluster/cluster.ts";
import { DEFAULT_CLUSTER } from "../../src/cluster/config.ts";

const MB = 1024 * 1024;

describe("Account", () => {
  test("reserves and frees bytes, and keeps its peak", () => {
    const a = new Account(0, "memory", 100, () => {});
    a.reserve(60, "a hash table", "");
    a.reserve(30, "a sort buffer", "");
    assert.equal(a.used, 90);
    assert.equal(a.free, 10);
    a.release(60);
    assert.equal(a.used, 30);
    assert.equal(a.peak, 90);
    assert.deepEqual(a.frame(), { capacity: 100, used: 30, peak: 90 });
  });

  test("memory that doesn't fit: OutOfMemoryError naming the node, the bytes needed and free, ending with the advice; nothing is reserved", () => {
    const a = new Account(3, "memory", 2 * MB, () => {});
    a.reserve(1.5 * MB, "a hash table", "");
    assert.throws(() => a.reserve(MB, "a sort buffer", "Give the nodes more memory."),
      (e: Error) => e instanceof OutOfMemoryError
        && e.message === "node 3 ran out of memory: a sort buffer needs 1.0 MB, but only 512 KB of its 2.0 MB are free. Give the nodes more memory.");
    assert.equal(a.used, 1.5 * MB, "the refused bytes are not reserved");
    assert.equal(a.peak, 1.5 * MB);
  });

  test("disk that doesn't fit: OutOfDiskError naming the node, the bytes needed and free, ending with the advice", () => {
    const a = new Account(1, "disk", MB, () => {});
    assert.throws(() => a.reserve(2 * MB, "a file", "Give the nodes more disk."),
      (e: Error) => e instanceof OutOfDiskError && !(e instanceof OutOfMemoryError)
        && e.message === "node 1 ran out of disk: a file needs 2.0 MB, but only 1.0 MB of its 1.0 MB are free. Give the nodes more disk.");
    assert.equal(a.used, 0);
  });

  test("exactly the capacity fits; freeing more than is reserved is an internal error", () => {
    const a = new Account(0, "disk", 10, () => {});
    a.reserve(10, "a file", "");
    assert.equal(a.free, 0);
    assert.throws(() => a.release(11), /internal error: node 0 was asked to free 11 bytes of disk, but only 10 are reserved/);
  });

  test("a cluster's nodes have a memory and a disk account of the configured sizes", () => {
    const n = new Cluster({ ...DEFAULT_CLUSTER, nodes: 2, memoryMB: 4, diskMB: 8 }).node(1);
    assert.deepEqual([n.memory.node, n.memory.kind, n.memory.capacity], [1, "memory", 4 * MB]);
    assert.deepEqual([n.diskSpace.node, n.diskSpace.kind, n.diskSpace.capacity], [1, "disk", 8 * MB]);
    assert.deepEqual({ memory: n.frame().memory, disk: n.frame().disk }, { memory: { capacity: 4 * MB, used: 0, peak: 0 }, disk: { capacity: 8 * MB, used: 0, peak: 0 } });
  });
});
