// What an executor needs of the infrastructure, as interfaces the domain defines: a
// clock for each task (where its CPU and IO go in time), the node's memory and disk
// space (as accounts: what goes where is the executor's memory manager's decision,
// memory.ts), its block store, reading a block another node holds, and fetching a broadcast from the driver.
// The simulation (sim.ts) implements them on the cluster; real IO could instead.

import type { Category, SegmentKind } from "../../../core/time.ts";
import type { Row } from "../../../core/types.ts";

/** The unit of work running when memory is reserved: it pays for disk writes. */
export interface SpillSink {
  spillWrite(bytes: number): void;
}

/** A block of rows on a node (a shuffle file, a spilled run). */
export interface RowBlock {
  readonly id: number;
  readonly rows: readonly Row[];
  readonly bytes: number;
  /** Set by the executor's memory manager when it writes the block to disk. */
  spilled: boolean;
}

/** One of the node's accounts (its memory, or its disk space), as an executor uses it. */
export interface NodeAccount {
  /** The node it belongs to, for errors. */
  readonly node: number;
  /** The bytes that can still be reserved. */
  readonly free: number;
  /** Reserves `bytes` for `what`; throws OutOfMemoryError or OutOfDiskError (ending
   * in `advice`) if they don't fit. */
  reserve(bytes: number, what: string, advice: string): void;
  release(bytes: number): void;
}

export interface NodeBlocks {
  put(rows: readonly Row[]): RowBlock;
  drop(id: number): void;
}

/** A block read from a node: its rows, or why there are none. */
export type BlockRead =
  | { readonly kind: "ok"; readonly rows: readonly Row[] }
  /** The node holding it is gone. */
  | { readonly kind: "gone" }
  /** The node is up but holds no such block (it was freed). */
  | { readonly kind: "missing" };

/** Where one task's time goes: on its slot's thread, waiting for the node's cores, network
 * and disk as it needs them. */
export interface TaskClock {
  /** CPU time is measured (the cost model's numbers are then ignored). */
  readonly measured: boolean;
  cpu(ns: number): void;
  /** CPU time measured outside the task (a data file decoded while it loaded). */
  cpuTaken(ns: number): void;
  readStorage(bytes: number): void;
  /** The node's local disk. */
  writeDisk(bytes: number): void;
  readDisk(bytes: number): void;
  /** Bytes to or from the driver. */
  network(bytes: number, dir: "in" | "out"): void;
  /** Bytes of a block that node `node` (another node) holds, read from it: the
   * transfer uses that node's network out and this node's network in together. */
  fetch(node: number, bytes: number): void;
  /** Ends the task, `finished` or failed: where its time went. */
  end(finished: boolean): { start: number; end: number; time: Record<Category, number>; segments: [SegmentKind, number, number][] };
}

export interface ExecutorPorts {
  /** A clock for a task in slot `slot` (on that slot's thread of the node), from `start`. */
  begin(slot: number, start: number): TaskClock;
  /** Block `block` of node `node`. */
  readBlock(node: number, block: number): BlockRead;
  /** A broadcast's rows, from the driver. */
  fetchBroadcast(broadcast: number): readonly Row[];
  /** The node's memory. */
  readonly memory: NodeAccount;
  /** The space on the node's disk. */
  readonly disk: NodeAccount;
  readonly blocks: NodeBlocks;
}
