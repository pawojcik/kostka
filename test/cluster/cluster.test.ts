// The cluster (cluster/cluster.ts), with no engine: it builds the machines its
// config describes (the config checked first), names the nodes there are when asked
// for one that doesn't exist, starts threads on its nodes, and stops a node once.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Cluster } from "../../src/cluster/cluster.ts";
import { DEFAULT_CLUSTER, clusterConfig } from "../../src/cluster/config.ts";

const MB = 1024 * 1024;
const noNode = (message: string) => (e: Error) => e instanceof RangeError && e.message === message;

describe("the cluster", () => {
  test("builds the nodes its config describes: ids 0 to n-1, the config's cores, memory and disk in bytes", () => {
    const c = new Cluster(clusterConfig({ nodes: 2, cores: 3, memoryMB: 1, diskMB: 2 }));
    assert.deepEqual(c.nodes.map((n) => n.id), [0, 1]);
    for (const n of c.nodes) {
      const f = n.frame();
      assert.equal(f.status, "up");
      assert.equal(f.cores, 3);
      assert.equal(f.memory.capacity, 1 * MB);
      assert.equal(f.disk.capacity, 2 * MB);
    }
    assert.equal(c.node(1), c.nodes[1]);
    assert.equal(c.plane.holder(1), c.nodes[1], "its data plane reads from its nodes");
  });

  test("a config that checkCluster refuses is a RangeError", () => {
    assert.throws(() => new Cluster({ ...DEFAULT_CLUSTER, nodes: 0 }), (e: Error) => e instanceof RangeError && /nodes must be 1 to 64, got 0/.test(e.message));
  });

  test("a node that doesn't exist: a RangeError that names the nodes there are", () => {
    assert.throws(() => new Cluster(clusterConfig({ nodes: 2 })).node(5), noNode("there is no node 5; the cluster has nodes 0 to 1"));
    assert.throws(() => new Cluster(clusterConfig({ nodes: 1 })).node(1), noNode("there is no node 1; the cluster has only node 0"));
  });

  test("thread(n) starts a thread on node n; on a node that doesn't exist, the same RangeError", () => {
    const c = new Cluster(clusterConfig({ nodes: 2 }));
    const t = c.thread(0);
    assert.equal(t.node, c.nodes[0]);
    assert.deepEqual(c.nodes[0]!.threads, [t]);
    assert.throws(() => c.thread(2), noNode("there is no node 2; the cluster has nodes 0 to 1"));
  });

  test("stop(n) marks node n gone, once", () => {
    const c = new Cluster(clusterConfig({ nodes: 2 }));
    c.stop(1, 0);
    assert.equal(c.nodes[1]!.up, false);
    assert.equal(c.nodes[1]!.frame().status, "gone");
    assert.equal(c.nodes[0]!.up, true);
    assert.throws(() => c.stop(1, 0), (e: Error) => e instanceof RangeError && e.message === "node 1 is gone already");
    assert.throws(() => c.stop(3, 0), noNode("there is no node 3; the cluster has nodes 0 to 1"));
  });
});
