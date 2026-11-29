// An executor's memory manager: the Spark-style engine's decision of what is held in
// memory and what is written to disk. Domain. It holds three kinds of things for the
// executor:
//
// - its running tasks' state (TaskMemory reserves it, within each task's share):
//   hash tables, aggregate groups, sort buffers;
// - the broadcast values its tasks built, which stay until RemoveBroadcast;
// - files written straight to the node's disk, never to memory: shuffle files, and
//   the sorted runs a Sort spills.
//
// Nothing it holds in memory can move to disk: a Sort spills by writing a run itself
// (a file, above), not by asking the manager. So the manager never spills; state that
// doesn't fit its share of the node's memory fails the task with OutOfMemoryError,
// ending in the advice it was held with, and a file that doesn't fit on the node's
// disk is the disk's OutOfDiskError. The node's accounts (NodeAccount, a port: the
// cluster's accounts satisfy it) keep the bytes.
//
// Invariants: what it holds in memory never passes its share, and is exactly what it
// reserved in the node's memory; a file on disk is marked `spilled` and reserved on
// the node's disk; each key is held at most once.

import { OutOfMemoryError, internal } from "../../../core/errors.ts";
import { mb } from "../../../core/rows.ts";
import type { NodeAccount, RowBlock, SpillSink } from "./ports.ts";

/** What an item is: a task's state, a broadcast value, a shuffle file or a spilled
 * run. */
export type HeldKind = "task" | "broadcast" | "shuffle" | "spill";

/** Things held under one label (and kind): their bytes and how many. */
export interface HeldGroup {
  readonly kind: HeldKind;
  readonly label: string;
  readonly bytes: number;
  readonly count: number;
}

/** What the manager holds, for the workbench: in memory (against its share) and on
 * the node's disk, grouped by label (`held`) and in the order held (`items`). */
export interface ExecutorMemoryState {
  readonly memory: { readonly share: number; readonly used: number; readonly peak: number; readonly held: readonly HeldGroup[]; readonly items: readonly HeldGroup[] };
  readonly disk: { readonly used: number; readonly peak: number; readonly held: readonly HeldGroup[]; readonly items: readonly HeldGroup[] };
}

interface Holding {
  readonly key: string;
  readonly kind: HeldKind;
  readonly label: string;
  readonly bytes: number;
  readonly onDisk: boolean;
  /** What to do if it doesn't fit: the end of the error's message. */
  readonly advice: string;
}

/** What to do when the disk is full: the end of OutOfDiskError's message. */
const DISK_ADVICE = "Give the nodes more memory or disk.";

export class ExecutorMemory {
  /** Who holds it, for errors ("executor 0"). */
  readonly owner: string;
  /** The bytes it may hold in memory: its share of the node's memory. */
  readonly share: number;
  private readonly memory: NodeAccount;
  private readonly disk: NodeAccount;
  private used = 0;
  private peak = 0;
  private onDisk = 0;
  private peakDisk = 0;
  private readonly held = new Map<string, Holding>();

  constructor(owner: string, share: number, memory: NodeAccount, disk: NodeAccount) {
    this.owner = owner;
    this.share = share;
    this.memory = memory;
    this.disk = disk;
  }

  has(key: string): boolean {
    return this.held.has(key);
  }

  /** Holds `bytes` of state in memory; throws OutOfMemoryError, ending in `advice`, if
   * they don't fit. */
  hold(key: string, kind: HeldKind, label: string, bytes: number, advice: string): void {
    if (this.held.has(key)) throw internal(`${this.owner} already holds ${key}`);
    const room = Math.max(0, Math.min(this.share - this.used, this.memory.free));
    if (bytes > room) {
      throw new OutOfMemoryError(`${this.owner} (on node ${this.memory.node}) ran out of memory: ${label} needs ${mb(bytes)}, but only ${mb(room)} of its ${mb(this.share)} are free. ${advice}`);
    }
    this.memory.reserve(bytes, label, advice);
    this.held.set(key, { key, kind, label, bytes, onDisk: false, advice });
    this.used += bytes;
    this.peak = Math.max(this.peak, this.used);
  }

  /** Grows what `key` holds to `bytes`, as hold() would hold it anew. */
  grow(key: string, bytes: number): void {
    const h = this.held.get(key);
    if (!h || h.onDisk) throw internal(`${this.owner} holds no state ${key}`);
    if (bytes <= h.bytes) return;
    this.free(h);
    this.hold(key, h.kind, h.label, bytes, h.advice);
  }

  /** Writes `block` straight to the node's disk, never to memory, and charges the
   * write to `sink`. Throws OutOfDiskError if it doesn't fit. */
  holdOnDisk(sink: SpillSink, key: string, kind: HeldKind, label: string, block: RowBlock): void {
    if (this.held.has(key)) throw internal(`${this.owner} already holds ${key}`);
    this.disk.reserve(block.bytes, label, DISK_ADVICE);
    block.spilled = true;
    this.held.set(key, { key, kind, label, bytes: block.bytes, onDisk: true, advice: "" });
    this.onDisk += block.bytes;
    this.peakDisk = Math.max(this.peakDisk, this.onDisk);
    sink.spillWrite(block.bytes);
  }

  /** Frees what `key` holds, in memory or on disk; nothing if it holds nothing. */
  release(key: string): void {
    const h = this.held.get(key);
    if (h) this.free(h);
  }

  private free(h: Holding): void {
    this.held.delete(h.key);
    if (h.onDisk) {
      this.disk.release(h.bytes);
      this.onDisk -= h.bytes;
    } else {
      this.memory.release(h.bytes);
      this.used -= h.bytes;
    }
  }

  state(): ExecutorMemoryState {
    const items = [...this.held.values()];
    const mem = items.filter((x) => !x.onDisk), disk = items.filter((x) => x.onDisk);
    return {
      memory: { share: this.share, used: this.used, peak: this.peak, held: byLabel(mem), items: strip(mem) },
      disk: { used: this.onDisk, peak: this.peakDisk, held: byLabel(disk), items: strip(disk) },
    };
  }
}

/** Holdings grouped by label. */
function byLabel(xs: readonly Holding[]): HeldGroup[] {
  const out = new Map<string, { kind: HeldKind; label: string; bytes: number; count: number }>();
  for (const x of xs) {
    const g = out.get(x.label) ?? { kind: x.kind, label: x.label, bytes: 0, count: 0 };
    g.bytes += x.bytes;
    g.count++;
    out.set(x.label, g);
  }
  return [...out.values()];
}

/** Neighbors of one label and kind (one stage's shuffle files, say) as one item of the
 * workbench's strip, at most 200 items. */
function strip(xs: readonly Holding[]): HeldGroup[] {
  const out: { kind: HeldKind; label: string; bytes: number; count: number }[] = [];
  for (const x of xs) {
    const last = out[out.length - 1];
    if (last && last.label === x.label && last.kind === x.kind) {
      last.bytes += x.bytes;
      last.count++;
    } else if (out.length < 200) out.push({ kind: x.kind, label: x.label, bytes: x.bytes, count: 1 });
  }
  return out;
}
