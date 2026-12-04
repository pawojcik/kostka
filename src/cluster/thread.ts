// A thread: a sequence of units of work on one node, run one at a time on the
// thread's own clock. Infrastructure: an engine starts the threads it needs on a
// node (as many as it runs units side by side there) and runs its units on them.
//
// A thread is not a core. Its unit asks the node for each piece of work in turn, and
// waits only for the resource that piece needs (resource.ts):
//
// - CPU work needs one of the node's cores;
// - a table read and bytes from the scheduler need the node's network in, and bytes
//   sent to the scheduler need its network out (the interface is full duplex: the two
//   don't wait for each other);
// - a transfer from another node (a block it holds) needs this node's network in and
//   the other node's network out at the same time: it starts when both are free;
// - spilling and reading spilled data need the node's disk.
//
// A unit can also wait for something another unit on the node makes (`waitUntil`: a
// hash table being built, or input being prefetched), holding no resource.
//
// A piece of work starts at the earliest time, from the unit's cursor on, when its
// resource is free for as long as it takes. A unit is laid out as segments
// [kind, start, end]: the work's category, or the time it waited, which names what
// it waited for ("wait:cpu", "wait:network", "wait:disk", "wait:table",
// "wait:prefetch"). While a unit waits for or does IO it holds no core, so another
// thread's CPU work runs meanwhile. Every piece of work is also recorded in the
// metrics of the nodes it used (node.ts), with the bytes it moved: a transfer in the
// metrics of both.
//
// Invariants: a thread's clock never goes back; it runs at most one unit at a time;
// a unit's segments are in order, do not overlap, and end at the unit's end; a
// transfer holds both nodes' ends over the same interval.

import { internal } from "../core/errors.ts";
import { zeroTime, type Category, type SegmentKind, type WaitFor } from "../core/time.ts";
import { ioCost, tableReadCost } from "./config.ts";
import type { MetricResource } from "./metrics.ts";
import type { Node } from "./node.ts";
import type { Resource } from "./resource.ts";

export type { SegmentKind, WaitFor };
export type Segment = [kind: SegmentKind, start: number, end: number];

/** How a unit ended: it finished its work, it failed, or it did work ahead for
 * another unit (which then finishes it). */
export type UnitOutcome = "finished" | "failed" | "ahead";

/** Where a unit's time went. */
export interface UnitTiming {
  readonly start: number;
  readonly end: number;
  readonly time: Record<Category, number>;
  readonly segments: Segment[];
  /** The other nodes it read from: their network out was booked, and their bytes
   * counted, so they changed too. */
  readonly peers: readonly number[];
}

export class Thread {
  readonly node: Node;
  /** Its number on its node, from 0, in the order the threads were started. */
  readonly id: number;
  private at = 0;
  private running: Unit | null = null;
  private lastTiming: UnitTiming | null = null;

  constructor(node: Node, id: number) {
    this.node = node;
    this.id = id;
  }

  /** When the thread is free for its next unit, in simulated ns. */
  get clock(): number {
    return this.at;
  }

  /** Now on the timeline of the unit it is running, or null if it runs none. */
  get runningAt(): number | null {
    return this.running?.cursor ?? null;
  }

  /** Where the time of the unit it ran last went, or null before its first. */
  get last(): UnitTiming | null {
    return this.lastTiming;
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
  ended(unit: Unit, timing: UnitTiming, outcome: UnitOutcome): void {
    if (this.running !== unit) throw internal(`thread ${this.id} of node ${this.node.id} is not running that unit`);
    this.running = null;
    this.lastTiming = timing;
    this.at = unit.cursor;
    this.node.ended(unit.time, outcome);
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
  private readonly peers = new Set<number>();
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
   * resource is free, and records it in the node's metrics as `metric`, with the
   * `bytes` it moves (a piece that takes no time still moves its bytes then).
   * Returns `ns` (the wait is not counted). */
  private work(resource: Resource, waits: WaitFor, kind: Category, ns: number, metric: MetricResource, bytes: number): number {
    if (ns <= 0) {
      this.node.booked(metric, this.cursor, this.cursor, bytes);
      return 0;
    }
    const start = resource.book(this.cursor, ns);
    if (start > this.cursor) this.put(`wait:${waits}`, this.cursor, start - this.cursor);
    this.put(kind, start, ns);
    this.time[kind] += ns;
    this.node.booked(metric, start, start + ns, bytes);
    return ns;
  }

  /** `ns` of CPU time, on one of the node's cores. */
  cpu(ns: number): number {
    this.live();
    return this.work(this.node.cores, "cpu", "cpu", ns, "cpu", 0);
  }

  /** Reads `bytes` of table storage, over the node's network in. Returns the ns it
   * took (not counting the wait). */
  readTable(bytes: number): number {
    this.live();
    this.node.bytes.storage_read += bytes;
    this.node.bytes.network_in += bytes;
    return this.work(this.node.networkIn, "network", "storage", tableReadCost(this.node.profile, bytes), "network_in", bytes);
  }

  /** Moves `bytes` over the node's network only: "in" from the scheduler, "out" to
   * it. The scheduler is not a machine, so it has no end to book. */
  network(dir: "in" | "out", bytes: number): number {
    this.live();
    this.node.bytes[dir === "in" ? "network_in" : "network_out"] += bytes;
    const resource = dir === "in" ? this.node.networkIn : this.node.networkOut;
    return this.work(resource, "network", "network", ioCost(this.node.profile, "network", bytes), dir === "in" ? "network_in" : "network_out", bytes);
  }

  /** Moves `bytes` from node `from` (another node, which holds them) to this one:
   * books this node's network in and `from`'s network out over the same interval,
   * from the earliest time from the cursor on when both are free that long. The
   * sender counts the bytes in its network_out, the receiver in its network_in.
   * Returns the ns it took (not counting the wait). */
  transfer(from: Node, bytes: number): number {
    this.live();
    if (from === this.node) throw internal(`node ${from.id} cannot transfer to itself: a read of a block on the same node uses no network`);
    const ns = ioCost(this.node.profile, "network", bytes);
    this.node.bytes.network_in += bytes;
    from.bytes.network_out += bytes;
    this.peers.add(from.id);
    if (ns <= 0) {
      this.node.booked("network_in", this.cursor, this.cursor, bytes);
      from.booked("network_out", this.cursor, this.cursor, bytes);
      return 0;
    }
    const into = this.node.networkIn, out = from.networkOut;
    // Ask each end in turn from the latest time the other could start; each answer
    // is the end of a booking or the time asked, never earlier, so the two meet at the
    // first time both are free.
    let start = this.cursor;
    for (;;) {
      const a = into.earliest(start, ns);
      start = out.earliest(a, ns);
      if (start === a) break;
    }
    if (into.book(start, ns) !== start || out.book(start, ns) !== start) throw internal(`a transfer from node ${from.id} to node ${this.node.id} found both ends free at ${start} ns, but could not book them there`);
    if (start > this.cursor) this.put("wait:network", this.cursor, start - this.cursor);
    this.put("network", start, ns);
    this.time.network += ns;
    this.node.booked("network_in", start, start + ns, bytes);
    from.booked("network_out", start, start + ns, bytes);
    return ns;
  }

  /** Waits, holding no resource, until `at` (ns), for what another unit on the node
   * is making (`waits`: a hash table it builds, or input it prefetches); nothing if
   * `at` is not later than the cursor. */
  waitUntil(at: number, waits: Extract<WaitFor, "table" | "prefetch">): void {
    this.live();
    if (at > this.cursor) this.put(`wait:${waits}`, this.cursor, at - this.cursor);
  }

  /** Writes or reads `bytes` on the node's local disk. */
  disk(dir: "write" | "read", bytes: number): number {
    this.live();
    this.node.bytes[dir === "write" ? "disk_written" : "disk_read"] += bytes;
    return this.work(this.node.disk, "disk", dir === "write" ? "spill_write" : "spill_read", ioCost(this.node.profile, "disk", bytes), dir === "write" ? "disk_write" : "disk_read", bytes);
  }

  /** Ends the unit: its thread is free from the unit's end. A unit that `finished`
   * counts in the node's runs and time; one that failed only took the time. */
  end(finished: boolean): UnitTiming {
    return this.close(finished ? "finished" : "failed");
  }

  /** Ends a unit that did work ahead for another (it read the other's input before
   * the other started): it counts in the node's time, not in its runs. */
  endAhead(): UnitTiming {
    return this.close("ahead");
  }

  private close(outcome: UnitOutcome): UnitTiming {
    if (this.over) throw internal("this unit has ended already");
    this.over = true;
    const timing: UnitTiming = { start: this.start, end: this.cursor, time: { ...this.time }, segments: this.segments, peers: [...this.peers] };
    this.thread.ended(this, timing, outcome);
    return timing;
  }
}
