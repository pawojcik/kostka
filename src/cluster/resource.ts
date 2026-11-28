// A resource of a node that units of work book in time: its cores, its network in,
// its network out, or its disk. Infrastructure: it knows nothing of what the work is.
//
// A resource has a capacity: how many pieces of work it does at once. Cores have
// one per core; the network in, the network out and the disk have 1. Each place is
// a lane: a list of booked intervals [start, end) that never overlap. A piece of work
// of `ns` asked for from `from` goes to the lane where it can start earliest, at the
// first gap from `from` on that is long enough, and holds that lane until it ends.
// So no more than `capacity` pieces of work ever run at once.
//
// A caller can also ask when a piece of work would start without booking it: a
// transfer between two nodes asks both ends until they agree on a start (thread.ts).
//
// Bookings that end before the time the caller says nothing can start before any
// more are forgotten, so the lanes stay short. Booking before that time is a bug,
// and fails.

import { internal } from "../core/errors.ts";

export class Resource {
  /** How many pieces of work it does at once. */
  readonly capacity: number;
  /** One list of booked intervals [start, end) per place: sorted, not overlapping. */
  private readonly lanes: [number, number][][];
  /** Nothing can be booked before this time any more. */
  private floor = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) throw internal(`a resource needs a capacity of at least 1, got ${capacity}`);
    this.capacity = capacity;
    this.lanes = Array.from({ length: capacity }, () => []);
  }

  /** The earliest time from `from` on when one of its places is free for `ns`
   * (more than 0), without booking it. */
  earliest(from: number, ns: number): number {
    return this.fit(from, ns).start;
  }

  /** Books `ns` (more than 0) at the earliest time from `from` on when one of its
   * places is free that long; returns that start. On a tie, the first place. */
  book(from: number, ns: number): number {
    const { lane, start, at } = this.fit(from, ns);
    lane.splice(at, 0, [start, start + ns]);
    // an interval that touches its neighbour becomes one with it: the lane stays short
    const touch = (j: number) => {
      const a = lane[j], b = lane[j + 1];
      if (!a || !b || a[1] !== b[0]) return;
      a[1] = b[1];
      lane.splice(j + 1, 1);
    };
    touch(at);
    if (at > 0) touch(at - 1);
    return start;
  }

  /** Where `ns` from `from` on fits earliest: the place, the start, and where its
   * interval goes in that place's lane. On a tie, the first place. */
  private fit(from: number, ns: number): { lane: [number, number][]; start: number; at: number } {
    if (!(ns > 0)) throw internal(`a booking needs a positive length, got ${ns} ns`);
    if (from < this.floor) throw internal(`a booking from ${from} ns, before ${this.floor} ns, which bookings were forgotten up to`);
    let best: { lane: [number, number][]; start: number; at: number } | null = null;
    for (const lane of this.lanes) {
      const fit = firstGap(lane, from, ns);
      if (!best || fit.start < best.start) best = { lane, ...fit };
    }
    // the constructor makes at least one lane
    return best!;
  }

  /** Nothing will be booked before `time` any more: forgets the bookings that end
   * by then. */
  forget(time: number): void {
    if (time <= this.floor) return;
    this.floor = time;
    for (const lane of this.lanes) while (lane[0] && lane[0][1] <= time) lane.shift();
  }
}

/** The first gap of `lane` from `from` on that is `ns` long: when it starts, and
 * where its interval goes in the lane. */
function firstGap(lane: readonly (readonly [number, number])[], from: number, ns: number): { start: number; at: number } {
  let start = from, at = 0;
  for (const [s, e] of lane) {
    if (s >= start + ns) break; // the gap before this interval is long enough
    if (e > start) start = e; // it overlaps: try right after it
    at++;
  }
  return { start, at };
}
