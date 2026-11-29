// The cluster: the simulated machines a query runs on, built once from its
// ClusterConfig before any engine starts. Infrastructure: it knows no engine. An
// engine is given a cluster and places its own runners on it, as threads of its
// nodes (thread.ts); it never builds a node itself.
//
// - Nodes: `config.nodes` machines (node.ts), numbered from 0, each with
//   `config.cores` cores, a network interface, a local disk, the accounts of its
//   memory and disk space (account.ts), and a block store (blocks.ts).
// - Data plane: reads a block from the node that holds it (blocks.ts).
// - Failures: `stop(n, at)` marks node n gone at time `at`, with everything on it.
//   The event loop (loop.ts) calls it, so that what the node sent and was not
//   delivered is lost too.
//
// Invariants: the nodes never change after the cluster is built; `nodes[i].id` is i;
// a node that is gone never comes back.

import { internal } from "../core/errors.ts";
import { IO_PROFILES, checkCluster, type ClusterConfig, type IOProfile } from "./config.ts";
import { BlockStore, DataPlane } from "./blocks.ts";
import { Node } from "./node.ts";
import type { Thread } from "./thread.ts";

export class Cluster {
  readonly config: ClusterConfig;
  readonly profile: IOProfile;
  readonly nodes: readonly Node[];
  readonly plane: DataPlane<Node>;

  /** Builds the machines `config` describes (checked first: a RangeError if it is
   * wrong). */
  constructor(config: ClusterConfig) {
    this.config = checkCluster(config);
    const profile = IO_PROFILES[config.io];
    if (!profile) throw internal(`checkCluster let through IO profile ${config.io}`);
    this.profile = profile;
    const memory = Math.round(config.memoryMB * 1024 * 1024), disk = Math.round(config.diskMB * 1024 * 1024);
    this.nodes = Array.from({ length: config.nodes }, (_, i) =>
      new Node(i, config.cores, profile, { memory, disk }, new BlockStore(i)));
    this.plane = new DataPlane(this.nodes);
  }

  /** Node `n`. Throws a RangeError that names the nodes there are if there is none. */
  node(n: number): Node {
    const node = this.nodes[n];
    if (!node) {
      const last = this.nodes.length - 1;
      throw new RangeError(`there is no node ${n}; the cluster has ${last === 0 ? "only node 0" : `nodes 0 to ${last}`}`);
    }
    return node;
  }

  /** Starts a thread on node `node`: a lane an engine runs its units on. */
  thread(node: number): Thread {
    return this.node(node).thread();
  }

  /** Node `n` fails at `at` (ns, the loop's time), with everything on it: its threads
   * run nothing more, its blocks are gone, its memory and disk are empty, and its
   * metrics show nothing after `at` (node.ts). Throws a RangeError if there is no node
   * `n`, or it is gone already. */
  stop(n: number, at: number): void {
    const node = this.node(n);
    if (!node.up) throw new RangeError(`node ${n} is gone already`);
    node.stop(at);
  }
}
