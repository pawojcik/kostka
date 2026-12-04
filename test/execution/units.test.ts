// Every engine's units of work on threads (cluster/thread.ts), as the workbench gets
// them: on 2 nodes of 2 cores, a query of several pipelines or stages lays out each
// unit's segments in order, without overlaps, up to the unit's end, and every wait
// names what it waited for: a core, the network, the disk, a hash table another unit
// builds, or input read ahead for it (kostka's prefetch).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDatabase } from "../../src/node.ts";
import { QUERIES as SAMPLE } from "../../src/loaders/sample/queries.ts";
import type { UnitFrame } from "../../src/execution/engine.ts";

const WAITS = new Set(["wait:cpu", "wait:network", "wait:disk", "wait:table", "wait:prefetch"]);
const WORK = new Set(["cpu", "storage", "network", "spill_write", "spill_read"]);

describe("units on threads, in every engine", async () => {
  const db = openDatabase();
  await db.loadSample();
  const sql = SAMPLE.find((q) => q.id === "s1")?.sql ?? "";

  for (const engine of db.engines.names()) {
    test(`${engine}: every unit's segments are in order, don't overlap, end at its end, and name what they waited for`, async () => {
      const e = db.compile(sql, { engine, cluster: { nodes: 2, cores: 2, io: "slow", cpu: "model" } }).start();
      await e.run();
      const st = e.state();
      const units: readonly UnitFrame[] = st.units;
      assert.ok(new Set(units.map((u) => u.group)).size > 1, "the query has several pipelines or stages");
      assert.ok(units.some((u) => u.node === 1), "both nodes ran units");
      for (const u of units) {
        assert.ok(u.thread >= 0 && u.thread < (st.nodes[u.node]?.threads.length ?? 0), `unit ${u.id} is on a thread of its node`);
        let at = u.start_ms;
        for (const [kind, s, end] of u.segments) {
          assert.ok(WORK.has(kind) || WAITS.has(kind), `unit ${u.id}: segment kind ${kind}`);
          assert.ok(s >= at, `unit ${u.id}: a segment from ${s} ms starts before the one before it ends (${at} ms)`);
          assert.ok(end > s, `unit ${u.id}: a segment from ${s} to ${end} ms`);
          at = end;
        }
        assert.equal(at, u.end_ms, `unit ${u.id} ends where its last segment ends`);
      }
    });
  }
});
