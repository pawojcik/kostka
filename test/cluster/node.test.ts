// A node's cores, network and disk, used by threads (cluster/node.ts, thread.ts), with
// no engine: a unit waits for a core only for its CPU work, for the network only for
// its transfers and for the disk only for its disk IO, each wait in a segment that
// names what it waited for; table reads come in over the network.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { IO_PROFILES, ioCost, tableReadCost, type IOProfile } from "../../src/cluster/config.ts";
import { Node } from "../../src/cluster/node.ts";
import type { Segment } from "../../src/cluster/thread.ts";
import { MemoryPool } from "../../src/cluster/memory.ts";
import { BlockStore } from "../../src/cluster/blocks.ts";

const cloud = IO_PROFILES.cloud!;
const node = (cores: number, profile: IOProfile = cloud) => new Node(0, cores, profile, new MemoryPool("N0", 1 << 20), new BlockStore(0));
const MB = 1024 * 1024;
const kinds = (segments: readonly Segment[]) => segments.map(([k]) => k);

/** The most segments of `kind` that cover one moment, over all `units`' segments. */
function mostAtOnce(units: readonly (readonly Segment[])[], kind: string): number {
  const edges = units.flat().filter(([k]) => k === kind).flatMap(([, s, e]) => [[s, 1], [e, -1]] as const);
  // at the same time, an end before a start: [0, 5) and [5, 9) do not overlap
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0, most = 0;
  for (const [, d] of edges) most = Math.max(most, (now += d));
  return most;
}

/** A unit's segments are in order, don't overlap, and end at its end. */
function wellFormed(t: { start: number; end: number; segments: readonly Segment[] }): void {
  let at = t.start;
  for (const [, s, e] of t.segments) {
    assert.ok(s >= at && e > s, `segment ${s}..${e} after ${at}`);
    at = e;
  }
  assert.equal(at, t.end);
}

describe("a node's cores", () => {
  test("2 cores, 6 threads: at most 2 units do CPU work at once; the others wait for a core", () => {
    const n = node(2);
    const threads = Array.from({ length: 6 }, () => n.thread());
    const timings = threads.map((th) => {
      const u = th.begin(0);
      u.cpu(5e6);
      u.network("in", 1024);
      u.cpu(3e6);
      return u.end(true);
    });
    timings.forEach(wellFormed);
    assert.equal(mostAtOnce(timings.map((t) => t.segments), "cpu"), 2);
    assert.ok(timings.some((t) => kinds(t.segments).includes("wait:cpu")), "a unit that found both cores busy waited for one");
    assert.deepEqual(kinds(timings[0]!.segments).filter((k) => k.startsWith("wait")), [], "the first unit found a core free");
    assert.equal(n.time.cpu, 6 * 8e6, "the wait is not CPU time");
    assert.equal(n.runs, 6);
  });

  test("two CPU-only units on two threads of a 2-core node end when one alone would", () => {
    const alone = node(2).thread().begin(0);
    alone.cpu(5e6);
    const one = alone.end(true);
    const n = node(2);
    const a = n.thread().begin(0), b = n.thread().begin(0);
    a.cpu(5e6);
    b.cpu(5e6);
    assert.equal(a.end(true).end, one.end);
    assert.equal(b.end(true).end, one.end);
    assert.deepEqual(n.threads.map((t) => t.clock), [one.end, one.end]);
  });

  test("a unit holds no core while it does IO: on 1 core, one thread's CPU work runs during another's network read", () => {
    const n = node(1);
    const reader = n.thread().begin(0), worker = n.thread().begin(0);
    const io = reader.network("in", MB);
    assert.ok(io > 2e6, "the read is longer than the CPU work");
    reader.cpu(1e6);
    worker.cpu(2e6);
    const r = reader.end(true), w = worker.end(true);
    assert.deepEqual(w.segments, [["cpu", 0, 2e6]], "it found the only core free while the read went on");
    assert.deepEqual(r.segments, [["network", 0, io], ["cpu", io, io + 1e6]]);
  });

  test("one thread never waits for itself: its segments follow each other", () => {
    const u = node(1).thread().begin(0);
    u.cpu(1e6);
    u.network("in", MB);
    u.disk("write", MB);
    u.cpu(1e6);
    const t = u.end(true);
    assert.ok(t.segments.every(([k]) => !k.startsWith("wait")));
    wellFormed(t);
  });
});

describe("a node's network and disk", () => {
  test("a network read and a disk write at once don't wait for each other; two network reads do", () => {
    const n = node(4);
    const net = ioCost(cloud, "network", MB), disk = ioCost(cloud, "disk", MB);
    const a = n.thread().begin(0), b = n.thread().begin(0), c = n.thread().begin(0);
    a.network("in", MB);
    b.disk("write", MB);
    c.network("in", MB);
    const ta = a.end(true), tb = b.end(true), tc = c.end(true);
    assert.deepEqual(ta.segments, [["network", 0, net]]);
    assert.deepEqual(tb.segments, [["spill_write", 0, disk]]);
    assert.deepEqual(tc.segments, [["wait:network", 0, net], ["network", net, 2 * net]]);
    assert.equal(n.bytes.network_in, 2 * MB);
  });

  test("the interface is full duplex: sending doesn't wait for receiving", () => {
    const n = node(2);
    const a = n.thread().begin(0), b = n.thread().begin(0);
    a.network("in", MB);
    b.network("out", MB);
    assert.ok(a.end(true).segments.every(([k]) => k === "network"));
    assert.ok(b.end(true).segments.every(([k]) => k === "network"));
    assert.equal(n.bytes.network_out, MB);
  });

  test("two disk reads at once take turns, the second with a wait:disk segment", () => {
    const n = node(2);
    const disk = ioCost(cloud, "disk", MB);
    const a = n.thread().begin(0), b = n.thread().begin(0);
    a.disk("read", MB);
    b.disk("read", MB);
    a.end(true);
    assert.deepEqual(b.end(true).segments, [["wait:disk", 0, disk], ["spill_read", disk, 2 * disk]]);
    assert.equal(n.bytes.spill_read, 2 * MB);
  });
});

describe("a table read", () => {
  test("is counted in network_in, booked on the network in, and priced by the slower of storage and network", () => {
    // cloud: storage 200 MB/s, network 125 MB/s: the network is the slower
    const expect = Math.round(cloud.storageLatencyMs * 1e6 + (MB / (cloud.networkMBs * 1e6)) * 1e9);
    assert.equal(tableReadCost(cloud, MB), expect);
    const slowStorage: IOProfile = { ...cloud, name: "test", storageMBs: 50 };
    assert.equal(tableReadCost(slowStorage, MB), Math.round(cloud.storageLatencyMs * 1e6 + (MB / 50e6) * 1e9), "storage slower than the network");
    assert.equal(tableReadCost(IO_PROFILES.none!, MB), 0);

    const n = node(2);
    const scan = n.thread().begin(0), fetch = n.thread().begin(0), send = n.thread().begin(0);
    assert.equal(scan.readTable(MB), expect);
    fetch.network("in", MB);
    send.network("out", MB);
    assert.deepEqual(scan.end(true).segments, [["storage", 0, expect]]);
    assert.equal(fetch.end(true).segments[0]![0], "wait:network", "it waited for the table read on the network in");
    assert.equal(send.end(true).segments[0]![0], "network", "the network out was free");
    assert.equal(n.bytes.network_in, 2 * MB);
    assert.equal(n.bytes.storage_read, MB);
    assert.equal(n.time.storage, expect);
  });
});

describe("a thread", () => {
  test("its rules: one unit at a time, not before its clock, ended once", () => {
    const n = node(1);
    const th = n.thread();
    const a = th.begin(10);
    assert.throws(() => th.begin(10), /running a unit already/);
    a.cpu(5);
    a.end(true);
    assert.throws(() => a.end(true), /ended already/);
    assert.throws(() => a.cpu(1), /has ended/);
    assert.throws(() => a.readTable(1), /has ended/);
    assert.throws(() => th.begin(0), /before its clock/);
    assert.throws(() => node(0), /at least one core/);
    assert.deepEqual(n.threads.map((t) => t.id), [0]);
    const other = n.thread();
    assert.equal(other.id, 1);
    assert.throws(() => other.ended(th.begin(20), true), /not running that unit/);
  });

  test("Node.forget(t): each of its four resources refuses a booking before t", () => {
    const n = node(2);
    n.forget(5e6);
    for (const r of [n.cores, n.networkIn, n.networkOut, n.disk]) assert.throws(() => r.book(5e6 - 1, 1), /before 5000000 ns/);
    assert.equal(n.disk.book(5e6, 1), 5e6);
  });

  test("a failed unit takes its time but does not count as a run", () => {
    const n = node(1);
    const th = n.thread();
    const u = th.begin(0);
    u.cpu(3e6);
    u.end(false);
    assert.equal(n.runs, 0);
    assert.equal(n.time.cpu, 0);
    assert.equal(th.clock, 3e6);
  });

  test("frame(): plain data with the node's cores and each thread's clock", () => {
    const n = node(2);
    n.thread();
    const u = n.thread().begin(0);
    u.cpu(2e6);
    u.end(true);
    const f = n.frame();
    assert.equal(f.cores, 2);
    assert.deepEqual(f.threads, [{ clock_ms: 0 }, { clock_ms: 2 }]);
    assert.equal(f.clock_ms, 2);
    assert.equal(f.status, "up");
    assert.deepEqual(structuredClone(f), f);
  });
});
