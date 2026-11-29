// An account: a node's memory, or the space on its disk, as a capacity in bytes.
// Infrastructure, shared by every engine. It reserves bytes, frees them, refuses a
// reservation that doesn't fit, and is emptied when its node is stopped (everything
// in it is gone); it decides nothing else. What to keep in memory, what to move to
// disk and when is the engine's decision (each engine has a memory manager of its
// own, with a node's accounts underneath).
//
// A refused reservation is an OutOfMemoryError (the memory) or an OutOfDiskError (the
// disk). Its message names the node, what needed the bytes, how many it needed and
// how many were free, and ends with the advice the caller gave: the engine knows what
// to change, the node does not.
//
// It tells its node of every reservation and free (`onChange`, with the bytes used
// after it), so that the node's metrics show how it filled up over time
// (metrics.ts). When its node is stopped it is cleared, and the node records that
// drop itself, at the time of the stop.
//
// Invariants: 0 <= used <= capacity; peak is the highest `used` so far.

import { OutOfDiskError, OutOfMemoryError, internal } from "../core/errors.ts";
import { mb } from "../core/rows.ts";

export { mb };

/** Which of a node's capacities an account is. */
export type AccountKind = "memory" | "disk";

/** An account as the workbench shows it, right after a step. */
export interface AccountFrame {
  readonly capacity: number;
  readonly used: number;
  readonly peak: number;
}

export class Account {
  /** The node it belongs to, for errors. */
  readonly node: number;
  readonly kind: AccountKind;
  readonly capacity: number;
  private usedBytes = 0;
  private peakBytes = 0;
  private readonly onChange: (used: number) => void;

  /** `onChange` is told the bytes used after each reservation and each free. */
  constructor(node: number, kind: AccountKind, capacity: number, onChange: (used: number) => void) {
    if (!(capacity >= 0)) throw internal(`a node's ${kind} needs a capacity of 0 bytes or more, got ${capacity}`);
    this.node = node;
    this.kind = kind;
    this.capacity = capacity;
    this.onChange = onChange;
  }

  get used(): number {
    return this.usedBytes;
  }

  get peak(): number {
    return this.peakBytes;
  }

  /** The bytes that can still be reserved. */
  get free(): number {
    return Math.max(0, this.capacity - this.usedBytes);
  }

  /** Reserves `bytes` for `what` ("a hash table", in the caller's words). If they
   * don't fit, nothing is reserved and it throws OutOfMemoryError or OutOfDiskError,
   * whose message ends with `advice`. */
  reserve(bytes: number, what: string, advice: string): void {
    if (!(bytes >= 0)) throw internal(`node ${this.node} was asked to reserve ${bytes} bytes of ${this.kind}`);
    if (this.usedBytes + bytes > this.capacity) {
      const message = `node ${this.node} ran out of ${this.kind}: ${what} needs ${mb(bytes)}, but only ${mb(this.free)} of its ${mb(this.capacity)} are free. ${advice}`;
      throw this.kind === "memory" ? new OutOfMemoryError(message) : new OutOfDiskError(message);
    }
    this.usedBytes += bytes;
    this.peakBytes = Math.max(this.peakBytes, this.usedBytes);
    this.onChange(this.usedBytes);
  }

  /** Frees `bytes` reserved before. Freeing more than is reserved is a bug in the
   * caller: an internal error. */
  release(bytes: number): void {
    if (!(bytes >= 0) || bytes > this.usedBytes) throw internal(`node ${this.node} was asked to free ${bytes} bytes of ${this.kind}, but only ${this.usedBytes} are reserved`);
    this.usedBytes -= bytes;
    this.onChange(this.usedBytes);
  }

  /** Everything reserved is gone (its node is stopped): used drops to 0. The peak
   * stays: it is the highest so far. It does not call `onChange`: the account can't
   * tell when the stop happened (no unit runs then), so the node records the drop
   * itself, at the stop's time. */
  clear(): void {
    this.usedBytes = 0;
  }

  frame(): AccountFrame {
    return { capacity: this.capacity, used: this.usedBytes, peak: this.peakBytes };
  }
}
