// The cluster is built once, before the engine starts, and a node's frame is only
// the machine (nodes-as-machines, task 03):
// - every engine in the registry, on 2 nodes, puts in `state().nodes` frames with
//   exactly the fields of a node's own frame (Node.frame), at every step: nothing the
//   engine added;
// - an engine runs on the Cluster it is given: the toy engine, started directly on
//   one, runs its units on that cluster's nodes.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDatabase } from "../../src/node.ts";
import { Database } from "../../src/api/database.ts";
import { Engines } from "../../src/execution/registry.ts";
import { openNodeSqlite } from "../../src/catalog/node-sqlite.ts";
import { MemoryFileStore } from "../../src/storage/file-store.ts";
import { Cluster } from "../../src/cluster/cluster.ts";
import { clusterConfig } from "../../src/cluster/config.ts";
import { QUERIES as SAMPLE } from "../../src/loaders/sample/queries.ts";
import { toy } from "../helpers/toy-engine.ts";

describe("a node's frame is only the machine", async () => {
  const db = openDatabase();
  await db.loadSample();
  const sql = SAMPLE.find((q) => q.id === "s1")?.sql ?? "";
  const config = clusterConfig({ nodes: 2, cpu: "model" });
  // the fields of a node's own frame, from a node of a cluster no engine touched,
  // and its metrics (the history adds them when a step is shown)
  const fields = [...Object.keys(new Cluster(config).node(0).frame()), "metrics"].sort();

  for (const engine of db.engines.names()) {
    test(`${engine}: every frame in state().nodes has exactly the node frame's fields, at every step`, async () => {
      const e = db.compile(sql, { engine, cluster: config }).start();
      await e.run();
      assert.ok(e.events.length > 10, "the query has steps");
      for (let at = 0; at < e.events.length; at++) {
        const nodes = e.state(at).nodes;
        assert.equal(nodes.length, 2);
        for (const f of nodes) assert.deepEqual(Object.keys(f).sort(), fields, `step ${at}, node ${f.node}`);
      }
    });
  }
});

describe("an engine runs on the cluster it is given", () => {
  test("the toy engine, started on a Cluster, runs its units on that cluster's nodes", async () => {
    const db = new Database(openNodeSqlite(), new MemoryFileStore(), new Engines([toy]));
    await db.createTable("t", [["x", "int"]]);
    const cluster = new Cluster(clusterConfig({ nodes: 3, cpu: "model" }));
    const e = toy.start({ optimized: db.compile("select x from t").optimized, reader: db.reader, cluster, settings: {} });
    assert.deepEqual(await e.run(), [[0], [1], [2]]);
    assert.deepEqual(cluster.nodes.map((n) => n.runs), [1, 1, 1], "each of its nodes ran a unit");
    assert.deepEqual(e.state().nodes.map(({ metrics: _, ...f }) => f), cluster.nodes.map((n) => n.frame()), "the state's nodes are that cluster's");
  });
});
