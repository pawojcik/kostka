// A running task's memory: a fixed share of its executor's memory, divided by its
// slots, so that every slot's task can hold as much at once. (Spark's unified memory
// manager lets tasks borrow from each other; a fixed share makes "more slots, less
// memory per task" plain.) Each operator of the task says how much it holds; `reserve` refuses a
// size that would take the task past its share, and the operator spills (a Sort) or
// fails (a HashAggregate).
//
// What it holds is also held by the executor's memory manager (memory.ts), which
// reserves it in the node's memory; the executor can still refuse it
// (OutOfMemoryError) if broadcast values fill the executor's memory.

import type { ExecutorMemory } from "./memory.ts";

/** What to do when a task's state doesn't fit: the end of its OutOfMemoryError. */
export const TASK_MEMORY_ADVICE = "Give each node more memory, or use fewer executors per node or fewer slots per executor (each task gets node memory / executors per node / slots per executor).";

export class TaskMemory {
  /** The bytes this task may hold. */
  readonly share: number;
  private readonly held = new Map<number, number>();
  private used = 0;
  peak = 0;
  private readonly executor: ExecutorMemory;
  /** The prefix of its keys in the executor's memory, and of its labels ("S2 task 3.0"). */
  private readonly key: string;
  private readonly label: string;

  constructor(share: number, executor: ExecutorMemory, key: string, label: string) {
    this.share = share;
    this.executor = executor;
    this.key = key;
    this.label = label;
  }

  /** Grows what `op` holds to `bytes`; false if the task's share would be passed (it
   * then holds what it held before). */
  reserve(op: number, what: string, bytes: number): boolean {
    const before = this.held.get(op) ?? 0;
    if (bytes <= before) return true;
    if (this.used - before + bytes > this.share) return false;
    const key = `${this.key}:op${op}`;
    if (this.held.has(op)) this.executor.grow(key, bytes);
    else this.executor.hold(key, "task", `${this.label} ${what}`, bytes, TASK_MEMORY_ADVICE);
    this.held.set(op, bytes);
    this.used += bytes - before;
    this.peak = Math.max(this.peak, this.used);
    return true;
  }

  free(op: number): void {
    const b = this.held.get(op);
    if (b === undefined) return;
    this.executor.release(`${this.key}:op${op}`);
    this.held.delete(op);
    this.used -= b;
  }

  /** The task ended: everything it held is freed. */
  close(): void {
    for (const op of [...this.held.keys()]) this.free(op);
  }
}
