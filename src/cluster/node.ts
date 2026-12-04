// A node: one simulated machine of the cluster. Infrastructure: engines start their
// own threads on nodes (thread.ts), and the node keeps the time.
//
// A node has four resources that are booked separately (resource.ts):
//
// - its cores: `cores` of them, each does one thread's CPU work at a time;
// - its network in: table reads, and bytes from other nodes or the scheduler;
// - its network out: bytes it sends, to the scheduler or to other nodes reading the
//   blocks it holds (a transfer between two nodes books both ends: thread.ts);
// - its local disk: spilling, and reading spilled data back.
//
// The network in, the network out and the disk each do one transfer at a time. A
// node also has two accounts (account.ts): its memory, and the space on its disk;
// they only reserve and free bytes, and what spills is the engine's decision. And it
// has its local block store. It runs any number of threads; their units wait for
// whichever resource is busy, and only for it.
//
// It records its metrics (metrics.ts): every piece of work booked on it, and every
// change of its accounts, with the step the history was recording then. A change
// made by a unit happens at that unit's time on its thread; one made outside a unit
// (a command the engine handles) at the loop's current time.
//
// A node that is stopped at time t (`stop`) holds nothing from then on: its memory
// and disk used are 0, and its series are 0 in every span from t on, in the steps
// from the stop on. The steps before keep what they showed then.
//
// Invariants: no more than `cores` pieces of CPU work run at once, and no more than
// one transfer at once on each of the network in, the network out and the disk.

import { internal } from "../core/errors.ts";
import { CATEGORIES, zeroTime, type Category } from "../core/time.ts";
import type { IOProfile } from "./config.ts";
import type { BlockStore } from "./blocks.ts";
import { Account, type AccountFrame } from "./account.ts";
import { MetricsLog, type MetricResource, type NodeMetrics } from "./metrics.ts";
import { Resource } from "./resource.ts";
import { Thread, type UnitOutcome } from "./thread.ts";

export { CATEGORIES, type Category };

/** Bytes a node moved, by where they went. A table read counts as both
 * storage_read and network_in: it comes over the network. */
export const BYTE_COUNTERS = ["storage_read", "network_in", "network_out", "disk_written", "disk_read"] as const;
export type ByteCounter = (typeof BYTE_COUNTERS)[number];

/** Simulated ns by category, in ms. */
function msOf(time: Readonly<Record<Category, number>>): Record<Category, number> {
  const out = zeroTime();
  for (const c of CATEGORIES) out[c] = time[c] / 1e6;
  return out;
}

/** A node as the workbench shows it, right after a step: what it is then, and its
 * metrics up to then. */
export interface NodeFrame extends NodeStatusFrame {
  readonly metrics: NodeMetrics;
}

/** What a node is right after a step, without its metrics: the history keeps one of
 * these per step, and adds the metrics when a step is shown (they are cut to the
 * elapsed time then). */
export interface NodeStatusFrame {
  readonly node: number;
  readonly status: "up" | "gone";
  readonly cores: number;
  /** Each thread's clock: when it is free for its next unit. */
  readonly threads: readonly { readonly clock_ms: number }[];
  /** The latest thread's clock. */
  readonly clock_ms: number;
  readonly busy_ms: number;
  /** Units that finished. */
  readonly runs: number;
  readonly time_ms: Readonly<Record<Category, number>>;
  readonly bytes: Readonly<Record<ByteCounter, number>>;
  readonly memory: AccountFrame;
  /** The space on its disk. */
  readonly disk: AccountFrame;
}

export class Node {
  readonly id: number;
  readonly profile: IOProfile;
  readonly cores: Resource;
  readonly networkIn = new Resource(1);
  readonly networkOut = new Resource(1);
  /** The disk's IO: one transfer at a time. */
  readonly disk = new Resource(1);
  /** The node's memory, as an account of bytes. */
  readonly memory: Account;
  /** The space on the node's disk, as an account of bytes. */
  readonly diskSpace: Account;
  readonly blocks: BlockStore;
  private stoppedAt: number | null = null;
  runs = 0;
  readonly time: Record<Category, number> = zeroTime();
  readonly bytes: Record<ByteCounter, number> = { storage_read: 0, network_in: 0, network_out: 0, disk_written: 0, disk_read: 0 };
  private readonly started: Thread[] = [];
  private readonly log = new MetricsLog();
  /** The loop's current time: an account change outside a unit happens then. */
  private loopTime = 0;

  /** `capacity`: the bytes of its memory and of its disk. */
  constructor(id: number, cores: number, profile: IOProfile, capacity: { readonly memory: number; readonly disk: number }, blocks: BlockStore) {
    if (!Number.isInteger(cores) || cores < 1) throw internal(`a node needs at least one core, got ${cores}`);
    this.id = id;
    this.profile = profile;
    this.cores = new Resource(cores);
    this.memory = new Account(id, "memory", capacity.memory, (used) => this.log.changed("memory", this.now, used));
    this.diskSpace = new Account(id, "disk", capacity.disk, (used) => this.log.changed("disk", this.now, used));
    this.blocks = blocks;
  }

  /** False once the node is gone (stopped), with everything it held. */
  get up(): boolean {
    return this.stoppedAt === null;
  }

  /** When the node stopped (ns), or null while it is up: what another node read
   * from it before then was read, what it would have read after never was. */
  get stopped(): number | null {
    return this.stoppedAt;
  }

  /** The node fails at `at` (ns), with everything on it: its accounts drop to 0 (what
   * was in its memory and on its disk is gone), and its metrics show nothing after
   * `at`, from the step being recorded now on. Its threads run nothing more: the loop
   * never starts a unit on a node that is gone. Work its threads had booked past `at`
   * (they run ahead of the loop) never happened: those units' events are lost with
   * the node, and the engine runs them again elsewhere. */
  stop(at: number): void {
    if (!this.up) throw internal(`node ${this.id} is stopped twice`);
    this.stoppedAt = at;
    this.log.stopped(at);
    // The drop to 0 happens at `at`, not at the node's `now`: no unit runs during a
    // stop, so `now` is the loop's time, which can be earlier than `at`.
    this.memory.clear();
    this.diskSpace.clear();
    this.log.changed("memory", at, 0);
    this.log.changed("disk", at, 0);
  }

  /** Starts a thread on the node: thread 0, 1, … in the order they are started. */
  thread(): Thread {
    const t = new Thread(this, this.started.length);
    this.started.push(t);
    return t;
  }

  get threads(): readonly Thread[] {
    return this.started;
  }

  /** When the node is free: its latest thread's clock. */
  get clock(): number {
    return Math.max(0, ...this.started.map((t) => t.clock));
  }

  get busy(): number {
    return CATEGORIES.reduce((s, c) => s + this.time[c], 0);
  }

  /** Nothing will be booked on the node before `time` any more: each resource
   * forgets what ended by then. The loop passes its current time, the same for every
   * node, not the node's own clocks: a reader on another node may book this node's
   * network out before them. It is also the time of an account change made outside a
   * unit. */
  forget(time: number): void {
    for (const r of [this.cores, this.networkIn, this.networkOut, this.disk]) r.forget(time);
    this.loopTime = Math.max(this.loopTime, time);
  }

  /** Now, for the node's accounts: the time of the unit running on one of its
   * threads, or else the loop's current time. */
  private get now(): number {
    for (const t of this.started) {
      const at = t.runningAt;
      if (at !== null) return at;
    }
    return this.loopTime;
  }

  /** What is booked and changed on the node from now on belongs to step `step` (the
   * history calls it as it records each step). */
  recording(step: number): void {
    this.log.recording(step);
  }

  /** Called by a thread for each piece of work on the node: `resource` from `start`
   * to `end` (ns), moving `bytes`. */
  booked(resource: MetricResource, start: number, end: number, bytes: number): void {
    this.log.book(resource, start, end, bytes);
  }

  /** The node's series right after step `at`: `buckets` equal spans from 0 to
   * `until` (ns), counting only what was booked up to that step. */
  metrics(at: number, buckets: number, until: number): NodeMetrics {
    return this.log.series(at, buckets, until, this.cores.capacity);
  }

  /** Called by a thread when its unit ends, with the unit's time. A unit that failed
   * only took the time: it counts in neither the runs nor the time. One that did work
   * ahead for another counts in the time, not the runs. */
  ended(time: Readonly<Record<Category, number>>, outcome: UnitOutcome): void {
    if (outcome === "failed") return;
    if (outcome === "finished") this.runs++;
    for (const c of CATEGORIES) this.time[c] += time[c];
  }

  frame(): NodeStatusFrame {
    return {
      node: this.id, status: this.up ? "up" : "gone", cores: this.cores.capacity,
      threads: this.started.map((t) => ({ clock_ms: t.clock / 1e6 })), clock_ms: this.clock / 1e6,
      busy_ms: this.busy / 1e6, runs: this.runs,
      time_ms: msOf(this.time),
      bytes: { ...this.bytes },
      memory: this.memory.frame(), disk: this.diskSpace.frame(),
    };
  }
}
