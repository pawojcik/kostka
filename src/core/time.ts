// Where simulated time goes: the vocabulary the cluster (which keeps the time) and
// every engine (which reports its work) share. A node's idle time is the rest of the
// query's time.

export const CATEGORIES = ["cpu", "storage", "network", "spill_write", "spill_read"] as const;
export type Category = (typeof CATEGORIES)[number];

/** What a unit of work can wait for: a core, the network, the disk, a hash table
 * another unit on its node is building (kostka: two splits of a worker that need
 * the same table build it once), or its input being read ahead for it (kostka's
 * prefetch, still going when the split starts). */
export const WAITS = ["cpu", "network", "disk", "table", "prefetch"] as const;
export type WaitFor = (typeof WAITS)[number];

/** A segment of a unit's time: a category of work, or waiting for a resource. */
export type SegmentKind = Category | `wait:${WaitFor}`;

/** A record with 0 for every category. */
export function zeroTime(): Record<Category, number> {
  return { cpu: 0, storage: 0, network: 0, spill_write: 0, spill_read: 0 };
}
