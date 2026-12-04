// kostka's worker (engines/kostka/worker/worker.ts) on the simulated cluster: one
// worker per node, whose memory share is the node's whole memory, and, on a node of
// 2 cores, a split whose state doesn't fit fails alone: it fails on its own state,
// holds no state after, and what the other splits of the worker wrote stays.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { OutOfMemoryError } from "../../../../src/core/errors.ts";
import type { Database } from "../../../../src/api/database.ts";
import type { Execution } from "../../../../src/execution/engine.ts";
import { SimExecution } from "../../../../src/engines/kostka/sim.ts";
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

const MB = 1024 * 1024;

describe("kostka's worker: one per node", () => {
  test("its memory share is the node's whole memory: on a node of 4 MB and 2 cores, 3 MB of state fits", () => {
    const e = kostka(db.compile("select count(*) from f", { cluster: { nodes: 2, cores: 2, memoryMB: 4 } }).start());
    assert.deepEqual(e.workers.map((w) => w.memory.share), [4 * MB, 4 * MB]);
    const sink = { spillWrite: () => {} };
    e.workers[0]!.memory.hold(sink, "t", "hash", "a hash table", 3 * MB, null, "");
    assert.equal(e.cluster.nodes[0]!.memory.free, 1 * MB, "held in the node's memory");
    assert.throws(() => e.workers[0]!.memory.hold(sink, "u", "hash", "another hash table", 2 * MB, null, "Use more nodes."),
      (err: Error) => err instanceof OutOfMemoryError && /W0 \(on node 0\) ran out of memory: another hash table needs 2\.0 MB, but only 1\.0 MB of its 4\.0 MB are free/.test(err.message));
  });

  test("on a node of 2 cores, a split whose state doesn't fit fails alone, and the query fails with its error", async () => {
    const sql = "select name, sum(v) from f join d on f.k = d.k group by name";
    const e = kostka(db.compile(sql, { cluster: { nodes: 1, cores: 2, memoryMB: 0.01, batchRows: 64 }, settings: { joinStrategy: "shuffle", shufflePartitions: 8 } }).start());
    await assert.rejects(e.run(), OutOfMemoryError);
    // each split that failed ran out of memory for its own state (the simulation runs
    // the worker's splits one after another, so each failure is its split's own)
    const failed = e.units.filter((u) => u.failed);
    assert.ok(failed.length >= 1);
    assert.ok(failed.every((u) => /^OutOfMemoryError: W0 \(on node 0\) ran out of memory: P\d+ /.test(u.failed!)), "each failed on its own state");
    // the splits that ran on the worker before, on both cores, finished
    const done = e.units.filter((u) => u.report);
    assert.ok(done.length > 0 && new Set(done.map((u) => u.thread)).size === 2, "splits finished on both cores");
    // no state is left of the failed splits: what is held is what the finished splits
    // wrote, and the hash tables they cached
    const st = e.workers[0]!.memory.state();
    const held = [...st.memory.items, ...st.disk.items];
    assert.ok(held.some((x) => x.kind === "output"));
    assert.ok(held.every((x) => x.kind === "output" || (x.kind === "hash" && x.label.endsWith("(cached)"))), `only finished splits' pieces and tables are held: ${JSON.stringify(held)}`);
  });
});
