// A node's metrics: what it records of the work it did over simulated time, and the
// series the workbench draws from it. Infrastructure, shared by every engine: it
// knows only resources, bytes and times.
//
// The node records every piece of work it books (`book`): which resource, when it
// started and ended, the bytes it moved (0 for CPU work), and the step it was booked
// in. And every change of its memory and disk accounts (`changed`): when, the bytes
// used after it, and the step. The step is the one the history is recording when the
// record is made (`recording`), so the series of a step leave out what came after it.
//
// `series(at, buckets, until, cores)` cuts the time from 0 to `until` into `buckets`
// equal spans, and gives for each, counting only what was recorded up to step `at`:
//
// - cpu: the busy core time in the span, divided by `cores` times its length (0 to 1);
// - network_in, network_out, disk_read, disk_write: the bytes moved in the span,
//   divided by its length, in bytes per second. A piece of work spreads its bytes
//   evenly over its time; one that took no time (an IO profile with no cost) puts all
//   its bytes in the span its instant falls in;
// - memory, disk: the highest bytes used in the span.
//
// So the series are exact: a CPU span times `cores` times the span's length sums to
// the CPU time booked, a byte rate times the span's length to the bytes moved, and the
// highest memory value is the account's peak.
//
// A node that is stopped at time t (`stopped`) did nothing after t: the work its
// threads had booked past t (units run ahead of the loop, on their thread's clock)
// is lost with it, and runs again on another node. So from the step it was stopped
// in on, the series leave out every piece of work after t (a piece that spans t
// keeps only its part before t, and its bytes in proportion), every account change
// from t on, and the accounts drop to 0 at t. The series of the steps before the stop
// keep it all: that is what was known then. A transfer from the stopped node to
// another node that ends after t is cut only here; the reader's unit ran, and its
// node's series keep the whole transfer.
//
// The accounts are changed in the order the simulation runs things, which is not
// always the order of their times: a unit runs ahead of the loop on its thread's own
// clock. A change is never stamped earlier than the one before it on the same
// account, so the series follow the account itself: they never go over its capacity,
// and their highest value is its peak.

import { internal } from "../core/errors.ts";
import type { AccountKind } from "./account.ts";

/** What a piece of work used: a core, the network in or out, or the disk. */
export const METRIC_RESOURCES = ["cpu", "network_in", "network_out", "disk_read", "disk_write"] as const;
export type MetricResource = (typeof METRIC_RESOURCES)[number];

/** The number of spans the state of an execution cuts each node's time into. */
export const METRIC_BUCKETS = 120;

/** A node's series, as the workbench draws them: `buckets` values each, one per span
 * of `bucket_ms`, from 0. */
export interface NodeMetrics {
  /** The length of each span, ms (0 if no time has passed). */
  readonly bucket_ms: number;
  /** Busy cores of all cores, 0 to 1. */
  readonly cpu: readonly number[];
  /** Bytes per second. */
  readonly network_in: readonly number[];
  readonly network_out: readonly number[];
  readonly disk_read: readonly number[];
  readonly disk_write: readonly number[];
  /** The highest bytes used in each span. */
  readonly memory: readonly number[];
  readonly disk: readonly number[];
}

interface Booking {
  readonly resource: MetricResource;
  readonly start: number;
  readonly end: number;
  readonly bytes: number;
  readonly step: number;
}

interface Change {
  readonly at: number;
  readonly used: number;
  readonly step: number;
}

export class MetricsLog {
  private readonly bookings: Booking[] = [];
  private readonly changes: Record<AccountKind, Change[]> = { memory: [], disk: [] };
  private step = 0;
  /** When the node was stopped, and in which step; null while it is up. */
  private stop: { readonly at: number; readonly step: number } | null = null;

  /** What is recorded from now on belongs to step `step`. */
  recording(step: number): void {
    if (!Number.isInteger(step) || step < this.step) throw internal(`a node's metrics cannot go back from step ${this.step} to step ${step}`);
    this.step = step;
  }

  /** The node was stopped at `at` (ns): from this step on, the series show nothing
   * after `at`. */
  stopped(at: number): void {
    if (this.stop) throw internal(`a node's metrics were stopped twice: at ${this.stop.at} ns and at ${at} ns`);
    this.stop = { at, step: this.step };
  }

  /** A piece of work on `resource` from `start` to `end` (ns), moving `bytes`. */
  book(resource: MetricResource, start: number, end: number, bytes: number): void {
    if (!(end >= start) || !(bytes >= 0)) throw internal(`a booking of ${bytes} bytes on ${resource} from ${start} ns to ${end} ns`);
    if (end === start && bytes === 0) return;
    this.bookings.push({ resource, start, end, bytes, step: this.step });
  }

  /** The `kind` account has `used` bytes from `at` (ns) on: or from its last change,
   * if that was later. */
  changed(kind: AccountKind, at: number, used: number): void {
    const list = this.changes[kind];
    const last = list[list.length - 1];
    list.push({ at: Math.max(at, last?.at ?? 0), used, step: this.step });
  }

  /** The series as they were right after step `at`: `buckets` equal spans from 0 to
   * `until` (ns), on a node of `cores` cores. */
  series(at: number, buckets: number, until: number, cores: number): NodeMetrics {
    if (!Number.isInteger(buckets) || buckets < 1) throw internal(`metrics need at least one span, got ${buckets}`);
    const len = until > 0 ? until / buckets : 0;
    // the span time `t` falls in; the last one also holds `until` itself
    const span = (t: number) => (len > 0 ? Math.min(buckets - 1, Math.max(0, Math.floor(t / len))) : buckets - 1);
    // nothing counts from the time the node was stopped, if it was by step `at`
    const cut = this.stop && this.stop.step <= at ? this.stop.at : Infinity;
    const sums: Record<MetricResource, number[]> = {
      cpu: new Array<number>(buckets).fill(0), network_in: new Array<number>(buckets).fill(0), network_out: new Array<number>(buckets).fill(0),
      disk_read: new Array<number>(buckets).fill(0), disk_write: new Array<number>(buckets).fill(0),
    };
    // Every array here has `buckets` values, and span() gives 0 to buckets - 1, so
    // the `!`s below index values that are there.
    for (const b of this.bookings) {
      if (b.step > at) continue;
      const into = sums[b.resource];
      // CPU work counts its busy time, IO its bytes
      const amount = b.resource === "cpu" ? b.end - b.start : b.bytes;
      if (b.start >= cut) continue;
      // a piece that spans the cut keeps only its part before it
      const end = Math.min(b.end, cut);
      if (b.end === b.start || len === 0) {
        into[span(b.start)]! += b.end > b.start ? amount * ((end - b.start) / (b.end - b.start)) : amount;
        continue;
      }
      for (let i = span(b.start); i <= span(end); i++) {
        const overlap = Math.min(end, i === buckets - 1 ? Infinity : (i + 1) * len) - Math.max(b.start, i * len);
        if (overlap > 0) into[i]! += amount * (overlap / (b.end - b.start));
      }
    }
    const seconds = len / 1e9;
    const rate = (xs: number[]) => xs.map((x) => (seconds > 0 ? x / seconds : 0));
    return {
      bucket_ms: len / 1e6,
      cpu: sums.cpu.map((x) => (len > 0 ? x / (cores * len) : 0)),
      network_in: rate(sums.network_in), network_out: rate(sums.network_out),
      disk_read: rate(sums.disk_read), disk_write: rate(sums.disk_write),
      memory: this.levels("memory", at, buckets, len, span, cut), disk: this.levels("disk", at, buckets, len, span, cut),
    };
  }

  /** The highest bytes used in each span, from the changes recorded up to step `at`,
   * and 0 from `cut` on (the node was stopped then). */
  private levels(kind: AccountKind, at: number, buckets: number, len: number, span: (t: number) => number, cut: number): number[] {
    // `out` has `buckets` values, and span() and `filled` stay below that
    const out = new Array<number>(buckets).fill(0);
    let level = 0, filled = 0;
    const changes = this.changes[kind].filter((c) => c.step <= at && c.at < cut);
    if (cut < Infinity) changes.push({ at: cut, used: 0, step: at });
    for (const c of changes) {
      const i = span(c.at);
      // the spans before this one hold the level as it was, and so does this one up
      // to the change, unless the change is right at its start
      for (; filled < i; filled++) out[filled] = Math.max(out[filled]!, level);
      if (c.at > i * len) out[i] = Math.max(out[i]!, level);
      level = c.used;
      out[i] = Math.max(out[i]!, level);
      filled = i + 1;
    }
    for (; filled < buckets; filled++) out[filled] = Math.max(out[filled]!, level);
    return out;
  }
}
