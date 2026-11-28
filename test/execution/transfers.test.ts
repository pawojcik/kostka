// A transfer between two nodes books both ends (cluster/thread.ts), in every engine:
// after a query with a shuffle on 2 nodes, the bytes the nodes sent (network_out)
// are the bytes they read from each other. The query returns no rows, so no bytes
// go to the scheduler, and it has no join, so nothing is broadcast: every byte in
// besides table reads came from the other node.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDatabase } from "../../src/node.ts";

describe("transfers between nodes, in every engine", async () => {
  const db = openDatabase();
  await db.loadSample();
  const sql = "select user_id, count(*) n from orders group by user_id having count(*) > 1000000";

  for (const engine of db.engines.names()) {
    test(`${engine}: the nodes' network_out adds up to the bytes they read from each other`, async () => {
      const e = db.compile(sql, { engine, cluster: { nodes: 2, cores: 2, io: "slow", cpu: "model" } }).start();
      await e.run();
      assert.deepEqual(e.result(), []);
      const nodes = e.state().nodes;
      assert.equal(nodes.length, 2);
      const sent = nodes.reduce((s, n) => s + n.bytes.network_out, 0);
      const fromEachOther = nodes.reduce((s, n) => s + n.bytes.network_in - n.bytes.storage_read, 0);
      assert.ok(fromEachOther > 0, "the shuffle moved bytes between the nodes");
      assert.equal(sent, fromEachOther);
    });
  }
});
