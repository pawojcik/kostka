// A worker's memory manager: kostka's decision of what stays in memory and what goes
// to disk. Domain. It holds three kinds of things for the worker:
//
// - blocks: the rows of the pieces it wrote, waiting for their readers; they can
//   spill to the node's disk;
// - prefetched blocks: input its queued splits read ahead (a data file's bytes, or a
//   copy of a piece from another node); they can spill too, before pieces do, and
//   are dropped instead when the disk has no room for them;
// - state that cannot spill: hash tables, aggregate groups, sort buffers.
//
// The worker may hold at most its share: all of its node's memory, since it is the
// node's one worker. When something new doesn't fit, prefetched blocks are spilled
// to disk first (or dropped, if the disk is full), then pieces, oldest first; a
// piece that still doesn't fit goes straight to disk; state that still doesn't fit
// fails the split with OutOfMemoryError, ending in the advice it was held with. The
// node's accounts (NodeAccount, a port: the cluster's accounts satisfy it) keep the
// bytes: the memory what is in memory, the disk what was spilled. A piece that
// doesn't fit on the disk first drops the prefetched blocks there; if it still
// doesn't fit, it is the disk's OutOfDiskError.
//
// A prefetch is the least urgent thing it holds, and never fails the query: it goes
// into memory only if there is room without spilling anything, else to disk if the
// disk has room, else it is not kept (`holdPrefetch` says where it went, and
// `wherePrefetch` says so before the worker reads it).
//
// Writing to disk takes time: the manager tells the running split (its SpillSink) how
// many bytes it wrote, and the split charges the time.
//
// Invariants: what it holds in memory never passes its share, and is exactly what it
// reserved in the node's memory; a block on disk is marked `spilled` and reserved on
// the node's disk; a prefetched block it dropped to make room is marked `dropped`;
// each key is held at most once.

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

/** A block of prefetched input: the manager marks it `spilled` when it moves it to
 * disk, and `dropped` when it is not kept (no room for it anywhere, or freed to make
 * room): its split then reads that input itself when it starts. */
export interface PrefetchedBlock extends SpillableBlock {
  dropped: boolean;
}

/** What the manager holds things for: an operator's kind of state or block, or a
 * prefetch of a queued split's input. */
export type HeldKind = HoldKind | "prefetch";

/** Where a prefetched block goes: into memory, to the node's disk, or nowhere. */
export type PrefetchPlace = "memory" | "disk" | "dropped";

/** Things held under one label (and kind): their bytes and how many. */
export interface HeldGroup {
  readonly kind: HeldKind;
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
  /** Prefetched blocks it freed to make room for something more urgent. */
  readonly dropped: number;
}

interface Holding {
  readonly key: string;
  readonly kind: HeldKind;
  readonly label: string;
  readonly bytes: number;
  onDisk: boolean;
  /** A piece's block (it can spill), or null for state and prefetched blocks. */
  readonly block: SpillableBlock | null;
  /** A prefetched block (it can spill, or be dropped), or null. */
  readonly prefetched: PrefetchedBlock | null;
  /** What to do if it doesn't fit: the end of the error's message. */
  readonly advice: string;
}

/** What to do when the disk is full: the end of OutOfDiskError's message. */
const DISK_ADVICE = "Give the nodes more memory or disk.";

export class WorkerMemory {
  /** Who holds it, for errors ("W0"). */
  readonly owner: string;
  /** The bytes it may hold in memory: its share, all of its node's memory. */
  readonly share: number;
  private readonly memory: NodeAccount;
  private readonly disk: NodeAccount;
  private used = 0;
  private peak = 0;
  private onDisk = 0;
  private peakDisk = 0;
  private spills = 0;
  private dropped = 0;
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

  /** Holds `bytes` for `block` (a piece, which can spill) or for state that cannot (no
   * block), spilling prefetched blocks, then pieces, oldest first, to make room. A
   * piece that still doesn't fit goes straight to disk; state is an OutOfMemoryError
   * ending in `advice`. */
  hold(sink: SpillSink, key: string, kind: HoldKind, label: string, bytes: number, block: SpillableBlock | null, advice: string): void {
    if (this.held.has(key)) throw internal(`${this.owner} already holds ${key}`);
    const h: Holding = { key, kind, label, bytes, onDisk: false, block, prefetched: null, advice };
    if (bytes > this.room()) {
      const spilled = this.makeRoom(sink, bytes);
      if (bytes > this.room()) {
        if (!block) {
          throw new OutOfMemoryError(`${this.owner} (on node ${this.memory.node}) ran out of memory: ${label} needs ${mb(bytes)}, but only ${mb(this.room())} of its ${mb(this.share)} are free after spilling ${mb(spilled)} to disk. ${advice}`);
        }
        this.toDisk(sink, h, block);
        return;
      }
    }
    this.inMemory(h);
  }

  /** Where a prefetched block of `bytes` would go now: into memory if it fits without
   * spilling anything, else to disk if the disk has room, else nowhere. */
  wherePrefetch(bytes: number): PrefetchPlace {
    if (bytes <= this.room()) return "memory";
    if (bytes <= this.disk.free) return "disk";
    return "dropped";
  }

  /** Holds a prefetched block where `wherePrefetch` says, and returns that place. It
   * spills nothing to make room, and never throws for want of room: a block that fits
   * nowhere is not held, and is marked `dropped`. */
  holdPrefetch(sink: SpillSink, key: string, label: string, block: PrefetchedBlock): PrefetchPlace {
    if (this.held.has(key)) throw internal(`${this.owner} already holds ${key}`);
    const h: Holding = { key, kind: "prefetch", label, bytes: block.bytes, onDisk: false, block: null, prefetched: block, advice: DISK_ADVICE };
    const place = this.wherePrefetch(block.bytes);
    switch (place) {
      case "memory":
        this.inMemory(h);
        break;
      case "disk":
        this.toDisk(sink, h, block);
        break;
      case "dropped":
        block.dropped = true;
        break;
      default: {
        const never: never = place;
        throw internal(`a prefetch cannot go to ${String(never)}`);
      }
    }
    return place;
  }

  /** Grows what `key` (state) holds to `bytes`, as hold() would hold it anew. */
  grow(sink: SpillSink, key: string, bytes: number): void {
    const h = this.held.get(key);
    if (!h) throw internal(`${this.owner} does not hold ${key}`);
    if (h.kind === "prefetch") throw internal(`${this.owner} cannot grow ${key}: it is a prefetched block`);
    if (bytes <= h.bytes) return;
    this.free(h);
    this.hold(sink, key, h.kind, h.label, bytes, null, h.advice);
  }

  /** Frees what `key` holds, in memory or on disk; nothing if it holds nothing. */
  release(key: string): void {
    const h = this.held.get(key);
    if (h) this.free(h);
  }

  /** Holds `h` in memory: the caller made sure it fits. */
  private inMemory(h: Holding): void {
    if (h.bytes > this.room()) throw internal(`${this.owner} holds ${h.key} in memory, but only ${this.room()} of its ${h.bytes} bytes fit`);
    this.memory.reserve(h.bytes, h.label, h.advice);
    this.held.set(h.key, h);
    this.used += h.bytes;
    this.peak = Math.max(this.peak, this.used);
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

  /** Makes room for `bytes` in memory: moves prefetched blocks to disk first (or drops
   * them, if the disk has no room for them), then spills pieces, each oldest first,
   * until `bytes` fit. Returns the bytes that left memory. */
  private makeRoom(sink: SpillSink, bytes: number): number {
    let freed = 0;
    for (const h of [...this.held.values()]) {
      if (bytes <= this.room()) return freed;
      if (h.onDisk || !h.prefetched) continue;
      freed += h.bytes;
      if (h.bytes <= this.disk.free) this.spill(sink, h, h.prefetched);
      else this.drop(h, h.prefetched);
    }
    for (const h of [...this.held.values()]) {
      if (bytes <= this.room()) return freed;
      if (h.onDisk || !h.block) continue;
      freed += h.bytes;
      this.spill(sink, h, h.block);
    }
    return freed;
  }

  /** Moves `h`, in memory, to disk; it keeps its place in the order held. */
  private spill(sink: SpillSink, h: Holding, block: SpillableBlock): void {
    this.toDisk(sink, h, block);
    this.memory.release(h.bytes);
    this.used -= h.bytes;
  }

  /** Frees a prefetched block to make room: its split will read its input itself. */
  private drop(h: Holding, block: PrefetchedBlock): void {
    this.free(h);
    block.dropped = true;
    this.dropped++;
  }

  /** Puts `h`'s block on the node's disk, and holds it there. A piece first drops
   * prefetched blocks on the disk, oldest first, to make room there, but only if
   * that makes it fit; if it can't fit, it is the disk's OutOfDiskError, and no
   * prefetch was dropped for nothing. */
  private toDisk(sink: SpillSink, h: Holding, block: SpillableBlock): void {
    const droppable = [...this.held.values()].reduce((a, x) => a + (x.onDisk && x.prefetched ? x.bytes : 0), 0);
    if (!h.prefetched && h.bytes <= this.disk.free + droppable) {
      for (const x of [...this.held.values()]) {
        if (h.bytes <= this.disk.free) break;
        if (x.onDisk && x.prefetched) this.drop(x, x.prefetched);
      }
    }
    this.disk.reserve(h.bytes, `spilling ${h.label}`, DISK_ADVICE);
    h.onDisk = true;
    block.spilled = true;
    this.held.set(h.key, h);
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
      spills: this.spills, dropped: this.dropped,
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

/** Neighbors of one label and kind (the pieces of one output, say) as one item of the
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
