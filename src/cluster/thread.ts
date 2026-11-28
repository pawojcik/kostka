// A thread: a sequence of units of work on one node, run one at a time on the
// thread's own clock. Infrastructure: an engine starts the threads it needs on a
// node (kostka one per worker, Spark one per task slot) and runs its units on them.
//
// A thread is not a core. Its unit asks the node for each piece of work in turn, and
// waits only for the resource that piece needs (resource.ts):
//
// - CPU work needs one of the node's cores;
// - a table read and bytes from another node need the node's network in, and bytes
//   sent need its network out (the interface is full duplex: the two don't wait for
//   each other);
// - spilling and reading spilled data need the node's disk.
//
// A piece of work starts at the earliest time, from the unit's cursor on, when its
// resource is free for as long as it takes. A unit is laid out as segments
// [kind, start, end]: the work's category, or the time it waited, which names what
// it waited for ("wait:cpu", "wait:network", "wait:disk"). While a unit waits for or
// does IO it holds no core, so another thread's CPU work runs meanwhile.
//
// Invariants: a thread's clock never goes back; it runs at most one unit at a time;
// a unit's segments are in order, do not overlap, and end at the unit's end.

import { internal } from "../core/errors.ts";
import { zeroTime, type Category, type SegmentKind, type WaitFor } from "../core/time.ts";
import { ioCost, tableReadCost } from "./config.ts";
import type { Node } from "./node.ts";
import type { Resource } from "./resource.ts";

export type { SegmentKind, WaitFor };
export type Segment = [kind: SegmentKind, start: number, end: number];

/** Where a unit's time went. */
export interface UnitTiming {
  readonly start: number;
  readonly end: number;
  readonly time: Record<Category, number>;
  readonly segments: Segment[];
}

export class Thread {
  readonly node: Node;
  /** Its number on its node, from 0, in the order the threads were started. */
  readonly id: number;
  private at = 0;
  private running: Unit | null = null;

  constructor(node: Node, id: number) {
    this.node = node;
    this.id = id;
  }

  /** When the thread is free for its next unit, in simulated ns. */
  get clock(): number {
    return this.at;
  }

  /** Starts laying out a unit at `start` (not before the thread's clock). */
  begin(start: number): Unit {
    if (this.running) throw internal(`thread ${this.id} of node ${this.node.id} is running a unit already`);
    if (start < this.at) throw internal(`a unit cannot start on thread ${this.id} of node ${this.node.id} at ${start} ns, before its clock (${this.at} ns)`);
    const unit = new Unit(this, start);
    this.running = unit;
    return unit;
  }

  /** Called by its unit when it ends. */
  ended(unit: Unit, finished: boolean): void {
    if (this.running !== unit) throw internal(`thread ${this.id} of node ${this.node.id} is not running that unit`);
    this.running = null;
    this.at = unit.cursor;
    this.node.ended(unit.time, finished);
  }
}

/** A unit of work being laid out on a thread: the engine reports its CPU and IO as
 * it runs, and the unit places each piece in time on the resource it needs. */
export class Unit {
  readonly thread: Thread;
  readonly start: number;
  /** Now, on the thread's timeline. */
  cursor: number;
  readonly segments: Segment[] = [];
  readonly time: Record<Category, number> = zeroTime();
  private over = false;

  constructor(thread: Thread, start: number) {
    this.thread = thread;
    this.start = this.cursor = start;
  }

  get node(): Node {
    return this.thread.node;
  }

  private live(): void {
    if (this.over) throw internal("this unit has ended");
  }

  private put(kind: SegmentKind, start: number, ns: number): void {
    const last = this.segments[this.segments.length - 1];
    if (last && last[0] === kind && last[2] === start) last[2] += ns;
    else this.segments.push([kind, start, start + ns]);
    this.cursor = start + ns;
  }

  /** `ns` of work of `kind` on `resource`, from the cursor on: waits until the
   * resource is free. Returns `ns` (the wait is not counted). */
  private work(resource: Resource, waits: WaitFor, kind: Category, ns: number): number {
    if (ns <= 0) return 0;
    const start = resource.book(this.cursor, ns);
    if (start > this.cursor) this.put(`wait:${waits}`, this.cursor, start - this.cursor);
    this.put(kind, start, ns);
    this.time[kind] += ns;
    return ns;
  }

  /** `ns` of CPU time, on one of the node's cores. */
  cpu(ns: number): number {
    this.live();
    return this.work(this.node.cores, "cpu", "cpu", ns);
  }

  /** Reads `bytes` of table storage, over the node's network in. Returns the ns it
   * took (not counting the wait). */
  readTable(bytes: number): number {
    this.live();
    this.node.bytes.storage_read += bytes;
    this.node.bytes.network_in += bytes;
    return this.work(this.node.networkIn, "network", "storage", tableReadCost(this.node.profile, bytes));
  }

  /** Moves `bytes` over the node's network: "in" from another node or the
   * scheduler, "out" to them. */
  network(dir: "in" | "out", bytes: number): number {
    this.live();
    this.node.bytes[dir === "in" ? "network_in" : "network_out"] += bytes;
    const resource = dir === "in" ? this.node.networkIn : this.node.networkOut;
    return this.work(resource, "network", "network", ioCost(this.node.profile, "network", bytes));
  }

  /** Writes or reads `bytes` on the node's local disk. */
  disk(dir: "write" | "read", bytes: number): number {
    this.live();
    this.node.bytes[dir === "write" ? "spill_written" : "spill_read"] += bytes;
    return this.work(this.node.disk, "disk", dir === "write" ? "spill_write" : "spill_read", ioCost(this.node.profile, "disk", bytes));
  }

  /** Ends the unit: its thread is free from the unit's end. A unit that `finished`
   * counts in the node's runs and time; one that failed only took the time. */
  end(finished: boolean): UnitTiming {
    if (this.over) throw internal("this unit has ended already");
    this.over = true;
    this.thread.ended(this, finished);
    return { start: this.start, end: this.cursor, time: { ...this.time }, segments: this.segments };
  }
}
