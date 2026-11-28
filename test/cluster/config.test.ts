// The cluster's settings: nodes and cores per node, checked; a setting the cluster
// does not have is refused, and so is `workers`, the old name of nodes: a query that
// gives it is told to use nodes for the machines and kostka's workersPerNode for its
// workers.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULT_CLUSTER, clusterConfig } from "../../src/cluster/config.ts";
import { tables } from "../helpers/db.ts";

describe("cluster settings", () => {
  test("the defaults: one node with one core", () => {
    assert.deepEqual(clusterConfig(), DEFAULT_CLUSTER);
    assert.equal(DEFAULT_CLUSTER.nodes, 1);
    assert.equal(DEFAULT_CLUSTER.cores, 1);
  });

  test("a setting the cluster does not have is refused, with the settings it has", () => {
    // options from JSON (the workbench's), where any key can be
    const options = JSON.parse('{ "nodes": 2, "slots": 3 }');
    assert.throws(() => clusterConfig(options), /the cluster has no setting "slots": its settings are nodes, cores, memoryMB/);
  });

  test("a query with cluster: { workers: 2 } fails, naming nodes and workersPerNode", async () => {
    const db = await tables({ t: { columns: [["x", "int"]], rows: [[1]] } });
    assert.throws(() => db.compile("select x from t", { cluster: { workers: 2 } }),
      (e: Error) => e instanceof RangeError && /\bnodes\b/.test(e.message) && /\bworkersPerNode\b/.test(e.message));
  });

  test("nodes and cores: whole numbers from 1 to 64", () => {
    assert.equal(clusterConfig({ cores: 4 }).cores, 4);
    for (const cores of [0, 65, 1.5]) assert.throws(() => clusterConfig({ cores }), new RegExp(`cores must be 1 to 64, got ${cores}`));
    for (const nodes of [0, 65, 2.5]) assert.throws(() => clusterConfig({ nodes }), new RegExp(`nodes must be 1 to 64, got ${nodes}`));
  });
});
