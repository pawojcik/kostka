// The context one split runs in on a simulated worker: the adapter between kostka's
// worker (the domain) and the cluster (the infrastructure). It reports the split's
// CPU and IO time to its unit on the worker's thread (cluster/thread.ts), which
// places each piece in time on the node's cores, network or disk, and prices IO; it
// fetches pieces through the data plane (a piece on another node is a transfer that
// books both nodes' networks); and it passes the rest (pieces written,
// memory, inputs, filters, the cache, results) to the worker.
//
// What the worker prefetched for the split is read from the worker's copy instead:
// nothing to pay if it is in memory, a read of the node's disk if it spilled, and a
// wait if it is still being read. The prefetch itself runs in a PrefetchRun: a unit
// on the worker's prefetch thread, which books the node's network, storage and disk
// as a split does, while the worker's cores compute.
//
// CPU time is either the cost model's (operators report it with `cpu()`), or
// measured: every operator instance is wrapped (`timed`), and the context keeps a
// stack of the operators running. The time between two events (an operator called
// or returning, or IO charged) goes to the operator on top, so each operator gets its
// *own* time, not that of the operators it pushes rows to, and CPU and IO segments
// come out in the order they happened.

import { internal } from "../../core/errors.ts";
import type { Row, Value } from "../../core/types.ts";
import type { OutputBuffer, PieceRef, Split } from "./physical/buffer.ts";
import type { Charged, HoldKind } from "./physical/context.ts";
import { rowsBytes } from "../../core/rows.ts";
import type { OperatorInstance, SourceInstance } from "./physical/operator.ts";
import type { CpuMode } from "../../cluster/config.ts";
import type { Category } from "../../core/time.ts";
import type { Unit } from "../../cluster/thread.ts";
import type { Node } from "../../cluster/node.ts";
import { BlockLostError, type Block, type DataPlane } from "../../cluster/blocks.ts";
import { PieceLostError } from "./protocol.ts";
import type { PrefetchContext, Prefetched, SplitHooks, UnitContext, Work } from "./worker/worker.ts";

export class RunContext implements UnitContext {
  readonly worker: number;
  /** The node a worker is on: where its pieces are read from. */
  private readonly nodeOf: (worker: number) => number;
  readonly split: Split;
  readonly pipeline: number;
  readonly batchRows: number;
  readonly notes = new Map<Charged, string[]>();
  private readonly unit: Unit;
  private current: Charged | null = null;
  readonly measured: boolean;
  /** Measured mode: the operators running now, innermost last, and when the time
   * since was last charged. */
  private readonly running: Charged[] = [];
  private mark = 0;
  private readonly hooks: SplitHooks;
  private readonly plane: DataPlane<Node>;

  constructor(unit: Unit, worker: number, nodeOf: (worker: number) => number, work: Work, hooks: SplitHooks, batchRows: number, cpu: CpuMode, plane: DataPlane<Node>) {
    this.measured = cpu === "measured";
    this.unit = unit;
    this.worker = worker;
    this.nodeOf = nodeOf;
    this.split = work.assigned.split;
    this.pipeline = work.pipeline.index;
    this.batchRows = batchRows;
    this.hooks = hooks;
    this.plane = plane;
    if (this.measured) this.mark = performance.now();
  }

  /** Now, in ns, on the thread's timeline. */
  get cursor(): number {
    return this.unit.cursor;
  }

  private addCpu(ns: number, op: Charged | null): void {
    const took = this.unit.cpu(ns);
    if (op) op.metrics.time.cpu += took;
  }

  /** IO of `kind`, done by `io` on the unit (which returns the ns it took). */
  private addIo(kind: Exclude<Category, "cpu">, op: Charged | null, io: (unit: Unit) => number): void {
    this.lap();
    const took = io(this.unit);
    if (op) op.metrics.time[kind] += took;
  }

  private as<T>(op: Charged, fn: () => T): T {
    const prev = this.current;
    this.current = op;
    try {
      return fn();
    } finally {
      this.current = prev;
    }
  }

  cpu(ns: number, op: Charged): void {
    if (!this.measured) this.addCpu(Math.round(ns), op);
  }

  cpuTaken(ns: number, op: Charged): void {
    if (!this.measured) return;
    this.lap();
    this.addCpu(ns, op);
  }

  /** Measured mode: charges the time since the last event to the operator on top. */
  private lap(): void {
    if (!this.measured) return;
    const now = performance.now();
    const top = this.running[this.running.length - 1];
    if (top) this.addCpu(Math.round((now - this.mark) * 1e6), top);
    this.mark = now;
  }

  enter(op: Charged): void {
    if (!this.measured) return;
    this.lap();
    this.running.push(op);
  }

  exit(): void {
    if (!this.measured) return;
    this.lap();
    this.running.pop();
  }

  /** Domain bookkeeping (messages, memory) is not charged as CPU time. */
  private aside<T>(fn: () => T): T {
    this.lap();
    try {
      return fn();
    } finally {
      if (this.measured) this.mark = performance.now();
    }
  }

  readStorage(bytes: number, op: Charged): void {
    const pre = this.hooks.prefetchedFile();
    if (!pre) {
      this.addIo("storage", op, (u) => u.readTable(bytes));
      return;
    }
    // the worker prefetched the bytes its source reads: check it on both sides
    if (pre.bytes !== bytes) throw internal(`split ${this.split.id} reads ${bytes} bytes of its data file, but ${pre.bytes} were prefetched`);
    this.fromPrefetch(pre, op);
  }

  /** Reads a prefetched block: waits for it if it is still being read, and reads it
   * from the node's disk if it spilled there. */
  private fromPrefetch(pre: Prefetched, op: Charged): void {
    this.waitUntil(pre.readyAt, "prefetch");
    if (pre.spilled) this.addIo("spill_read", op, (u) => u.disk("read", pre.bytes));
  }

  pieces(): readonly PieceRef[] {
    return this.hooks.pieces();
  }

  fetch(ref: PieceRef, op: Charged): readonly Row[] {
    // the piece is on the node of the worker that wrote it
    const from = this.nodeOf(ref.worker);
    const pre = this.hooks.prefetchedPiece(ref);
    let rows: readonly Row[];
    if (pre) {
      // a copy the worker read ahead: usable even if the piece's node stopped since,
      // but not if it stopped before the copy was read (that read never happened)
      const stopped = this.plane.holder(from).stopped;
      if (stopped !== null && stopped < pre.readAt) throw new PieceLostError(ref);
      if (!pre.rows || pre.bytes !== ref.bytes) throw internal(`the copy of piece ${ref.id} of W${ref.worker} prefetched for split ${this.split.id} is not that piece`);
      this.fromPrefetch(pre, op);
      rows = pre.rows;
    } else {
      const block = this.aside(() => pieceBlock(this.plane, from, ref));
      readPiece(this.plane, block, from, this.nodeOf(this.worker), ref, (kind, io) => this.addIo(kind, op, io));
      rows = block.rows;
    }
    op.metrics.bytesIn += ref.bytes;
    return rows;
  }

  store(buffer: OutputBuffer, partition: number, rows: Row[], op: Charged): PieceRef {
    const ref = this.aside(() => this.as(op, () => this.hooks.store(buffer, partition, rows, this)));
    op.metrics.bytesOut += ref.bytes;
    return ref;
  }

  send(rows: readonly Row[], op: Charged): void {
    const bytes = rowsBytes(rows);
    op.metrics.bytesOut += bytes;
    this.addIo("network", op, (u) => u.network("out", bytes));
    this.aside(() => this.hooks.send(rows));
  }

  input(buffer: number, partition: number): readonly PieceRef[] {
    return this.hooks.input(buffer, partition);
  }

  filterKeys(filter: number): ReadonlySet<Value> | null {
    return this.hooks.filterKeys(filter);
  }

  collectedKeys(filter: number, keys: Iterable<Value>): void {
    this.hooks.collectedKeys(filter, keys);
  }

  cache<T>(buffer: number, partition: number, key: string, build: (holdKey: string) => T): { value: T; hit: boolean } {
    return this.hooks.cache(this, buffer, partition, key, build);
  }

  waitUntil(at: number, waits: "table" | "prefetch"): void {
    this.lap();
    this.unit.waitUntil(at, waits);
  }

  hold(key: string, kind: HoldKind, label: string, bytes: number, op: Charged, hint?: string): void {
    this.aside(() => this.as(op, () => this.hooks.hold(this, key, kind, label, bytes, hint)));
  }

  grow(key: string, bytes: number, op: Charged): void {
    this.aside(() => this.as(op, () => this.hooks.grow(this, key, bytes)));
  }

  release(key: string): void {
    this.hooks.release(key);
  }

  spillWrite(bytes: number): void {
    this.addIo("spill_write", this.current, (u) => u.disk("write", bytes));
  }

  tableBuilt(op: Charged, info: { partition: number | null; rows: number; keys: number; bytes: number; again: boolean }, text: string): void {
    void op;
    void info;
    this.hooks.tableBuilt(text);
  }

  note(op: Charged, text: string): void {
    const list = this.notes.get(op) ?? [];
    if (list.length < 4) list.push(text);
    this.notes.set(op, list);
  }

  end(finished: boolean) {
    this.lap();
    const t = this.unit.end(finished);
    return { start: t.start, end: t.end, time: t.time, segments: t.segments, notes: this.notes };
  }
}

/** Runs `fn` as `op`'s own CPU time, in measured mode. Instances only ever run in a
 * RunContext (the worker's ports make both). */
function asOp<T>(op: Charged, ctx: unknown, fn: () => T): T {
  if (!(ctx instanceof RunContext)) throw internal("a timed operator ran outside a RunContext");
  ctx.enter(op);
  try {
    return fn();
  } finally {
    ctx.exit();
  }
}

/** An operator instance whose calls are timed as `op`'s CPU in measured mode. */
export function timed(op: Charged, inst: OperatorInstance): OperatorInstance {
  return {
    push: (ctx, batch) => asOp(op, ctx, () => inst.push(ctx, batch)),
    finish: (ctx) => asOp(op, ctx, () => inst.finish(ctx)),
    state: inst.state,
  };
}

export function timedSource(op: Charged, inst: SourceInstance): SourceInstance {
  return {
    prepare: inst.prepare,
    open: (ctx, split) => asOp(op, ctx, () => inst.open(ctx, split)),
    next: (ctx) => asOp(op, ctx, () => inst.next(ctx)),
    state: inst.state,
  };
}

/** The block of piece `ref`, on node `from`. Throws PieceLostError if that node is
 * gone. */
function pieceBlock(plane: DataPlane<Node>, from: number, ref: PieceRef): Block {
  try {
    return plane.read(from, ref.id);
  } catch (e) {
    // the worker's view of a block gone with its node
    if (e instanceof BlockLostError) throw new PieceLostError(ref);
    throw e;
  }
}

/** Charges reading piece `ref`'s block, on node `from`, to a unit on node `here`: a
 * disk read if it spilled; from another node, its network out and this node's
 * network in, together. A piece written by a worker on this node is read here, with
 * no network. */
function readPiece(plane: DataPlane<Node>, block: Block, from: number, here: number, ref: PieceRef, charge: (kind: "spill_read" | "network", io: (unit: Unit) => number) => void): void {
  if (block.spilled) charge("spill_read", (u) => u.disk("read", ref.bytes));
  if (from !== here) charge("network", (u) => u.transfer(plane.holder(from), ref.bytes));
}

/** The context a worker's prefetch runs in on the simulated cluster: its IO is laid
 * out as a unit on the worker's prefetch thread, beside the threads of its cores. It
 * books the node's network, storage and disk like a split's IO does, and waits for
 * them when they are busy; it does no CPU work. */
export class PrefetchRun implements PrefetchContext {
  private readonly unit: Unit;
  /** The node the worker is on. */
  private readonly here: number;
  /** The node a worker is on: where its pieces are read from. */
  private readonly nodeOf: (worker: number) => number;
  private readonly plane: DataPlane<Node>;

  constructor(unit: Unit, worker: number, nodeOf: (worker: number) => number, plane: DataPlane<Node>) {
    this.unit = unit;
    this.here = nodeOf(worker);
    this.nodeOf = nodeOf;
    this.plane = plane;
  }

  get cursor(): number {
    return this.unit.cursor;
  }

  readStorage(bytes: number): void {
    this.unit.readTable(bytes);
  }

  fetch(ref: PieceRef): readonly Row[] {
    const from = this.nodeOf(ref.worker);
    if (from === this.here) throw internal(`a prefetch reads piece ${ref.id} of W${ref.worker}, which is on its own node: it needs no reading ahead`);
    const block = pieceBlock(this.plane, from, ref);
    readPiece(this.plane, block, from, this.here, ref, (_, io) => io(this.unit));
    return block.rows;
  }

  spillWrite(bytes: number): void {
    this.unit.disk("write", bytes);
  }

  end(): number {
    return this.unit.endAhead().end;
  }
}
