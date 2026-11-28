// A transfer between two nodes books both ends (cluster/thread.ts), in every engine:
// after every step of a query with a shuffle on 2 nodes, the bytes the nodes sent
// (network_out) are the bytes they read from each other. The query returns no rows,
// so no bytes go to the scheduler, and it has no join, so nothing is broadcast:
// every byte in besides table reads came from the other node.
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
      assert.equal(e.state().nodes.length, 2);
      // at every step, not only at the end: a step where a unit read from the other
      // node shows that node's frame too, with its new network_out
      let moved = 0;
      for (let i = 0; i < e.events.length; i++) {
        const nodes = e.state(i).nodes;
        const sent = nodes.reduce((s, n) => s + n.bytes.network_out, 0);
        const fromEachOther = nodes.reduce((s, n) => s + n.bytes.network_in - n.bytes.storage_read, 0);
        assert.equal(sent, fromEachOther, `step ${i}: the bytes sent are the bytes read from each other`);
        moved = fromEachOther;
      }
      assert.ok(moved > 0, "the shuffle moved bytes between the nodes");
    });
  }
});
