// A worker's memory manager: kostka's decision of what stays in memory and what goes
// to disk. Domain. It holds two kinds of things for the worker:
//
// - blocks: the rows of the pieces it wrote, waiting for their readers; they can
//   spill to the node's disk;
// - state that cannot spill: hash tables, aggregate groups, sort buffers.
//
// The worker may hold at most its share of the node's memory. When something new
// doesn't fit, blocks are spilled to disk, oldest first; a block that still doesn't
// fit goes straight to disk; state that still doesn't fit fails the split with
// OutOfMemoryError, ending in the advice it was held with. The node's accounts
// (NodeAccount, a port: the cluster's accounts satisfy it) keep the bytes: the memory
// what is in memory, the disk what was spilled. A spill that doesn't fit on the disk
// is the disk's OutOfDiskError.
//
// Writing to disk takes time: the manager tells the running split (its SpillSink) how
// many bytes it wrote, and the split charges the time.
//
// Invariants: what it holds in memory never passes its share, and is exactly what it
// reserved in the node's memory; a block on disk is marked `spilled` and reserved on
// the node's disk; each key is held at most once.

import { OutOfMemoryError, internal } from "../../../core/errors.ts";
import { mb } from "../../../core/rows.ts";
import type { HoldKind } from "../physical/context.ts";

/** One of the node's accounts (its memory, or its disk space), as the worker uses it. */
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

/** The split running when memory is reserved: it pays for what is written to disk. */
export interface SpillSink {
  /** `bytes` were written to the node's disk (a block spilled, or went there). */
  spillWrite(bytes: number): void;
}

/** A block the manager can move to disk: it marks it `spilled` when it does. */
export interface SpillableBlock {
  readonly bytes: number;
  spilled: boolean;
}

/** Things held under one label (and kind): their bytes and how many. */
export interface HeldGroup {
  readonly kind: HoldKind;
  readonly label: string;
  readonly bytes: number;
  readonly count: number;
}

/** What the manager holds, for the workbench: in memory (against its share) and on
 * the node's disk, grouped by label (`held`) and in the order held (`items`). */
export interface WorkerMemoryState {
  readonly memory: { readonly share: number; readonly used: number; readonly peak: number; readonly held: readonly HeldGroup[]; readonly items: readonly HeldGroup[] };
  readonly disk: { readonly used: number; readonly peak: number; readonly held: readonly HeldGroup[]; readonly items: readonly HeldGroup[] };
  /** Blocks it put on disk: spilled to make room, or that went there on arrival. */
  readonly spills: number;
}

interface Holding {
  readonly key: string;
  readonly kind: HoldKind;
  readonly label: string;
  readonly bytes: number;
  onDisk: boolean;
  readonly block: SpillableBlock | null;
  /** What to do if it doesn't fit: the end of the error's message. */
  readonly advice: string;
}

/** What to do when the disk is full: the end of OutOfDiskError's message. */
const DISK_ADVICE = "Give the nodes more memory or disk.";

export class WorkerMemory {
  /** Who holds it, for errors ("W0"). */
  readonly owner: string;
  /** The bytes it may hold in memory: its share of the node's memory. */
  readonly share: number;
  private readonly memory: NodeAccount;
  private readonly disk: NodeAccount;
  private used = 0;
  private peak = 0;
  private onDisk = 0;
  private peakDisk = 0;
  private spills = 0;
  /** In the order held: the first is the oldest. */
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

  /** Holds `bytes` for `block` (which can spill) or for state that cannot (no block),
   * spilling blocks, oldest first, to make room. A block that still doesn't fit goes
   * straight to disk; state is an OutOfMemoryError ending in `advice`. */
  hold(sink: SpillSink, key: string, kind: HoldKind, label: string, bytes: number, block: SpillableBlock | null, advice: string): void {
    if (this.held.has(key)) throw internal(`${this.owner} already holds ${key}`);
    const h: Holding = { key, kind, label, bytes, onDisk: false, block, advice };
    if (bytes > this.room()) {
      const spilled = this.makeRoom(sink, bytes);
      if (bytes > this.room()) {
        if (!block) {
          throw new OutOfMemoryError(`${this.owner} (on node ${this.memory.node}) ran out of memory: ${label} needs ${mb(bytes)}, but only ${mb(this.room())} of its ${mb(this.share)} are free after spilling ${mb(spilled)} to disk. ${advice}`);
        }
        this.toDisk(sink, h, block);
        this.held.set(key, h);
        return;
      }
    }
    this.memory.reserve(bytes, label, advice);
    this.held.set(key, h);
    this.used += bytes;
    this.peak = Math.max(this.peak, this.used);
  }

  /** Grows what `key` (state) holds to `bytes`, as hold() would hold it anew. */
  grow(sink: SpillSink, key: string, bytes: number): void {
    const h = this.held.get(key);
    if (!h) throw internal(`${this.owner} does not hold ${key}`);
    if (bytes <= h.bytes) return;
    this.free(h);
    this.hold(sink, key, h.kind, h.label, bytes, null, h.advice);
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

  /** The bytes it can still hold in memory: what is left of its share, if the node
   * has that much free. */
  private room(): number {
    return Math.max(0, Math.min(this.share - this.used, this.memory.free));
  }

  /** Spills blocks in memory, oldest first, until `bytes` fit; returns the bytes
   * spilled. */
  private makeRoom(sink: SpillSink, bytes: number): number {
    let spilled = 0;
    for (const h of this.held.values()) {
      if (bytes <= this.room()) break;
      if (!h.block || h.onDisk) continue;
      this.toDisk(sink, h, h.block);
      this.memory.release(h.bytes);
      this.used -= h.bytes;
      spilled += h.bytes;
    }
    return spilled;
  }

  /** Puts `h`'s block on the node's disk (throws OutOfDiskError if it is full). */
  private toDisk(sink: SpillSink, h: Holding, block: SpillableBlock): void {
    this.disk.reserve(h.bytes, `spilling ${h.label}`, DISK_ADVICE);
    h.onDisk = true;
    block.spilled = true;
    this.onDisk += h.bytes;
    this.peakDisk = Math.max(this.peakDisk, this.onDisk);
    this.spills++;
    sink.spillWrite(h.bytes);
  }

  state(): WorkerMemoryState {
    const items = [...this.held.values()];
    const mem = items.filter((x) => !x.onDisk), disk = items.filter((x) => x.onDisk);
    return {
      memory: { share: this.share, used: this.used, peak: this.peak, held: byLabel(mem), items: strip(mem) },
      disk: { used: this.onDisk, peak: this.peakDisk, held: byLabel(disk), items: strip(disk) },
      spills: this.spills,
    };
  }
}

/** Holdings grouped by label. */
function byLabel(xs: readonly Holding[]): HeldGroup[] {
  const out = new Map<string, { kind: HoldKind; label: string; bytes: number; count: number }>();
  for (const x of xs) {
    const g = out.get(x.label) ?? { kind: x.kind, label: x.label, bytes: 0, count: 0 };
    g.bytes += x.bytes;
    g.count++;
    out.set(x.label, g);
  }
  return [...out.values()];
}

/** Neighbors of one label and kind (the pieces of one output, say) as one item of the
 * workbench's strip, at most 200 items. */
function strip(xs: readonly Holding[]): HeldGroup[] {
  const out: { kind: HoldKind; label: string; bytes: number; count: number }[] = [];
  for (const x of xs) {
    const last = out[out.length - 1];
    if (last && last.label === x.label && last.kind === x.kind) {
      last.bytes += x.bytes;
      last.count++;
    } else if (out.length < 200) out.push({ kind: x.kind, label: x.label, bytes: x.bytes, count: 1 });
  }
  return out;
}
