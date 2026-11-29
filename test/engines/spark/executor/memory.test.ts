// The Spark-style executor's memory manager (engines/spark/executor/memory.ts), with
// fake accounts and no cluster: its tasks' state and its broadcasts are held in
// memory within its share, and fail with OutOfMemoryError ending in the advice they
// were held with; shuffle files and spilled runs go straight to disk (charged to the
// task), and a full disk is the disk's OutOfDiskError. The node's accounts always
// hold exactly what the manager holds.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OutOfDiskError, OutOfMemoryError } from "../../../../src/core/errors.ts";
import { ExecutorMemory } from "../../../../src/engines/spark/executor/memory.ts";
import type { NodeAccount, RowBlock, SpillSink } from "../../../../src/engines/spark/executor/ports.ts";
import { TaskMemory } from "../../../../src/engines/spark/executor/task-memory.ts";

/** An account that records what is reserved, and refuses what doesn't fit. */
function account(capacity: number, kind: "memory" | "disk" = "memory") {
  const a = {
    node: 2, used: 0,
    get free() { return capacity - a.used; },
    reserve(bytes: number, what: string, advice: string) {
      if (a.used + bytes > capacity) throw (kind === "memory" ? new OutOfMemoryError(`node 2 ran out of memory: ${what}. ${advice}`) : new OutOfDiskError(`node 2 ran out of disk: ${what}. ${advice}`));
      a.used += bytes;
    },
    release(bytes: number) { a.used -= bytes; },
  };
  return a satisfies NodeAccount;
}

const sink = () => {
  const s = { written: [] as number[], spillWrite(b: number) { s.written.push(b); } };
  return s satisfies SpillSink;
};

const file = (bytes: number): RowBlock => ({ id: 0, rows: [], bytes, spilled: false });

function manager(share: number, disk = Infinity) {
  const memory = account(share), space = account(disk, "disk");
  return { m: new ExecutorMemory("executor 0", share, memory, space), memory, disk: space };
}

describe("the Spark-style executor's memory manager", () => {
  test("a task's state: held within the task's share, freed when it ends", () => {
    const { m, memory } = manager(1000);
    const t = new TaskMemory(100, m, "task:0", "S0 task 0.0");
    assert.ok(t.reserve(1, "groups", 60));
    assert.ok(!t.reserve(2, "sort buffer", 50), "60 + 50 is past the task's share of 100");
    assert.ok(t.reserve(2, "sort buffer", 40));
    assert.ok(t.reserve(1, "groups", 60), "no change");
    assert.equal(memory.used, 100);
    assert.deepEqual(m.state().memory.held, [{ kind: "task", label: "S0 task 0.0 groups", bytes: 60, count: 1 }, { kind: "task", label: "S0 task 0.0 sort buffer", bytes: 40, count: 1 }]);
    t.close();
    assert.equal(memory.used, 0);
    assert.equal(m.state().memory.peak, 100);
  });

  test("state past the executor's share: OutOfMemoryError naming the executor and its node, ending in the advice", () => {
    const { m, memory } = manager(100);
    m.hold("broadcast:0:op1", "broadcast", "broadcast 0", 80, "");
    const t = new TaskMemory(100, m, "task:0", "S1 task 0.0");
    assert.throws(() => t.reserve(1, "groups", 30),
      (e: Error) => e instanceof OutOfMemoryError
        && e.message.startsWith("executor 0 (on node 2) ran out of memory: S1 task 0.0 groups needs")
        && e.message.endsWith("Give each node more memory, or use fewer cores (each task gets memory / cores)."));
    assert.equal(memory.used, 80, "nothing was spilled to make room: an executor's memory holds nothing that can spill");
  });

  test("a broadcast that doesn't fit: OutOfMemoryError ending in the broadcast's advice", () => {
    const { m } = manager(100);
    assert.throws(() => m.hold("broadcast:0:op1", "broadcast", "broadcast 0", 200, "Lower broadcastThreshold."),
      (e: Error) => e instanceof OutOfMemoryError && e.message.endsWith("Lower broadcastThreshold."));
    assert.ok(!m.has("broadcast:0:op1"));
  });

  test("a shuffle file goes straight to disk: marked spilled, the write charged, no memory used", () => {
    const { m, memory, disk } = manager(100);
    const f = file(500), s = sink();
    m.holdOnDisk(s, "shuffle:0:0:0", "shuffle", "S0 shuffle 0 file", f);
    assert.ok(f.spilled);
    assert.deepEqual(s.written, [500]);
    assert.equal(memory.used, 0);
    assert.equal(disk.used, 500);
    assert.deepEqual(m.state().disk.held, [{ kind: "shuffle", label: "S0 shuffle 0 file", bytes: 500, count: 1 }]);
    m.release("shuffle:0:0:0");
    assert.equal(disk.used, 0);
    assert.equal(m.state().disk.peak, 500);
  });

  test("a full disk: the disk's OutOfDiskError, ending with the disk advice; nothing is held", () => {
    const { m, disk } = manager(100, 300);
    const f = file(500);
    assert.throws(() => m.holdOnDisk(sink(), "spill:0:0", "spill", "S0 task 0.0 spilled run", f),
      (e: Error) => e instanceof OutOfDiskError && e.message.endsWith("Give the nodes more memory or disk."));
    assert.ok(!f.spilled && !m.has("spill:0:0"));
    assert.equal(disk.used, 0);
  });
});
