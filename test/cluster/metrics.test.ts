// A node's metrics (cluster/metrics.ts, node.ts), with no engine (nodes-as-machines,
// task 07):
// - the series are exact: CPU times cores times the span's length sums to the CPU
//   time booked, each byte rate times the span's length to the bytes moved, and the
//   highest memory value is the account's peak;
// - what was booked after step `at` doesn't show in the series of step `at`;
// - an account change made by a unit is at the unit's time, one made outside a unit
//   at the loop's time;
// - a piece of work spreads its bytes evenly over its time, one with no time puts
//   them in its instant's span, and a span's memory is the highest used in it;
// - a node stopped at time t (task 09) shows 0 memory and disk used from then on, and
//   its series are 0 in every span from t on, in every step from the stop on, even
//   for work its threads had booked past t; the steps before keep what they showed,
//   and the other nodes' series (the reader of a transfer that spans t) don't change.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { IO_PROFILES, type IOProfile } from "../../src/cluster/config.ts";
import { Node } from "../../src/cluster/node.ts";
import { BlockStore } from "../../src/cluster/blocks.ts";
import { MetricsLog, type NodeMetrics } from "../../src/cluster/metrics.ts";
import { Cluster } from "../../src/cluster/cluster.ts";
import { clusterConfig } from "../../src/cluster/config.ts";
import { History } from "../../src/cluster/loop.ts";

const MB = 1024 * 1024;
const node = (id: number, cores = 2, profile: IOProfile = IO_PROFILES.cloud!) => new Node(id, cores, profile, { memory: 8 * MB, disk: 64 * MB }, new BlockStore(id));
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const close = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)), `${what}: ${actual}, expected ${expected}`);

/** The totals the series stand for: CPU ns, and bytes of each kind. */
function totals(m: NodeMetrics, cores: number) {
  const ns = m.bucket_ms * 1e6, s = m.bucket_ms / 1e3;
  return {
    cpu: sum(m.cpu) * cores * ns,
    network_in: sum(m.network_in) * s, network_out: sum(m.network_out) * s,
    disk_read: sum(m.disk_read) * s, disk_write: sum(m.disk_write) * s,
  };
}

describe("a node's metrics", () => {
  test("they are exact: CPU time, the bytes of every resource, and the memory peak, on 2 nodes with threads", () => {
    const c = new Cluster(clusterConfig({ nodes: 2, cores: 2, memoryMB: 8, diskMB: 64 }));
    const [a, b] = c.nodes;
    assert.ok(a && b);
    const history = new History(c.nodes, () => null);
    history.record({ ms: 0, kind: "start", text: "", node: null, refs: {}, messages: [] }, new Set([0, 1]));
    // three threads on A, doing CPU work, table reads, a transfer from B, and disk IO;
    // memory goes up and down
    const threads = [c.thread(0), c.thread(0), c.thread(0)];
    const cpu = [3e6, 7e6, 2.5e6];
    threads.forEach((t, i) => {
      const u = t.begin(0);
      u.cpu(cpu[i]!);
      u.readTable((i + 1) * MB);
      a.memory.reserve((i + 2) * MB, "a hash table", "");
      u.transfer(b, MB / 2);
      u.disk("write", MB);
      u.cpu(1e6);
      u.disk("read", MB / 4);
      a.memory.release((i + 2) * MB);
      u.network("out", 1000);
      u.end(true);
      history.record({ ms: 0, kind: "run", text: "", node: 0, refs: {}, messages: [] }, new Set([0, 1]));
    });
    a.memory.reserve(MB, "a hold", "");
    history.record({ ms: 0, kind: "hold", text: "", node: 0, refs: {}, messages: [] }, new Set([0]));
    const last = history.steps.length - 1;
    const [fa, fb] = history.nodesAt(last);
    assert.ok(fa && fb);
    const ta = totals(fa.metrics, 2), tb = totals(fb.metrics, 2);
    close(ta.cpu, sum(cpu) + 3e6, "A's CPU");
    close(ta.network_in, a.bytes.network_in, "A's network in");
    close(ta.network_out, a.bytes.network_out, "A's network out");
    close(ta.disk_write, a.bytes.disk_written, "A's disk write");
    close(ta.disk_read, a.bytes.disk_read, "A's disk read");
    close(tb.network_out, b.bytes.network_out, "B's network out");
    assert.equal(b.bytes.network_out, 1.5 * MB);
    assert.equal(tb.cpu, 0, "B did no CPU work");
    assert.equal(Math.max(...fa.metrics.memory), a.memory.peak, "A's highest memory is its peak");
    assert.equal(Math.max(...(history.nodesAt(1)[0]?.metrics.memory ?? [])), 2 * MB, "after the first unit, its peak then");
    assert.ok(fa.metrics.memory.every((x) => x <= a.memory.capacity), "never over its capacity");
    assert.equal(Math.max(...fa.metrics.disk), 0, "the disk's space account was never used");
    assert.equal(fa.metrics.cpu.length, 120);
    assert.ok(fa.metrics.cpu.every((x) => x >= 0 && x <= 1 + 1e-9), "CPU is 0 to 100%");
    assert.equal(fa.metrics.bucket_ms, fb.metrics.bucket_ms, "both nodes share the spans");
    close(fa.metrics.bucket_ms * 120, history.elapsedAt(last), "the spans cover 0 to the elapsed time");
  });

  test("an account change made by a unit happens at the unit's time; one made outside a unit, at the loop's time", () => {
    const n = node(0, 1);
    const u = n.thread().begin(0);
    u.cpu(5e6);
    n.memory.reserve(MB, "rows", ""); // at the unit's cursor: 5 ms
    u.end(true);
    // spans of 1 ms, up to 10 ms
    assert.deepEqual(n.metrics(0, 10, 10e6).memory, [0, 0, 0, 0, 0, MB, MB, MB, MB, MB]);
    n.forget(7e6); // the loop is at 7 ms
    n.memory.release(MB); // no unit runs: at 7 ms, right at span 7's start
    assert.deepEqual(n.metrics(0, 10, 10e6).memory, [0, 0, 0, 0, 0, MB, MB, 0, 0, 0]);
  });

  test("work booked after step `at` doesn't show in the series of step `at`", () => {
    const n = node(0, 1);
    const history = new History([n], () => null);
    const t = n.thread();
    const run = (ms: number, bytes: number) => {
      const u = t.begin(t.clock);
      u.cpu(ms * 1e6);
      u.readTable(bytes);
      n.memory.reserve(bytes, "rows", "");
      u.end(true);
      history.record({ ms: 0, kind: "run", text: "", node: 0, refs: {}, messages: [] }, new Set([0]));
    };
    run(4, MB); // step 0
    run(6, 2 * MB); // step 1
    const until = n.clock;
    const s0 = n.metrics(0, 10, until), s1 = n.metrics(1, 10, until);
    close(totals(s0, 1).cpu, 4e6, "step 0's CPU");
    close(totals(s1, 1).cpu, 10e6, "step 1's CPU");
    close(totals(s0, 1).network_in, MB, "step 0's network in");
    close(totals(s1, 1).network_in, 3 * MB, "step 1's network in");
    assert.equal(Math.max(...s0.memory), MB, "step 0's memory");
    assert.equal(Math.max(...s1.memory), 3 * MB, "step 1's memory");
    // the spans after step 0's work are idle in step 0's series, not in step 1's
    assert.equal(s0.network_in[9], 0);
    assert.ok((s1.network_in[9] ?? 0) > 0);
    // the frames the history adds them to agree
    assert.deepEqual(history.nodesAt(0)[0]?.metrics, n.metrics(0, 120, history.elapsedAt(0) * 1e6));
  });
});

describe("a node that is stopped", () => {
  test("shows nothing after the time it was stopped: 0 used, and 0 in every span from then on, even for work booked past it", () => {
    const c = new Cluster(clusterConfig({ nodes: 2, cores: 1, memoryMB: 8, diskMB: 64 }));
    const [a, b] = c.nodes;
    assert.ok(a && b);
    const history = new History(c.nodes, () => null);
    const step = (touched: number[]) => history.record({ ms: 0, kind: "run", text: "", node: null, refs: {}, messages: [] }, new Set(touched));
    const t = 10e6; // the stop
    // B's unit runs ahead, far past the stop (cloud profile): CPU 0-8 ms, holding
    // 2 MB of memory and 1 MB of disk space from 8 ms; a table read of 1 MB from 8 ms
    // (13.4 ms long); a spill of 3 MB to its disk; 5 ms of CPU
    const ub = c.thread(1).begin(0);
    ub.cpu(8e6);
    b.memory.reserve(2 * MB, "a hash table", "");
    b.diskSpace.reserve(MB, "a file", "");
    ub.readTable(MB);
    b.diskSpace.reserve(3 * MB, "spilling", "");
    ub.disk("write", 3 * MB);
    ub.cpu(5e6);
    const tb = ub.end(true);
    // A reads 1 MB from B from 8 ms (8.9 ms long), across the stop
    const ua = c.thread(0).begin(0);
    ua.cpu(8e6);
    ua.transfer(b, MB);
    const ta = ua.end(true);
    // the share of the segment of `kind` before the stop
    const before_t = (segs: typeof ta.segments, kind: string) => {
      const s = segs.find(([k]) => k === kind);
      assert.ok(s && s[1] < t && s[2] > t, `the ${kind} segment spans the stop`);
      return (t - s[1]) / (s[2] - s[1]);
    };
    const read = before_t(tb.segments, "storage"), sent = before_t(ta.segments, "network");
    assert.ok(tb.segments.every(([k, s]) => k !== "spill_write" || s >= t), "the spill is after the stop");
    step([0, 1]); // step 0: before the stop
    const until = Math.max(a.clock, b.clock), spans = 20, len = until / spans;
    const before = { a: a.metrics(0, spans, until), b: b.metrics(0, spans, until) };
    c.stop(1, t); // in step 1
    step([]); // step 1: B is gone
    step([0]); // step 2: a later one

    // its frame: nothing used, from the stop on
    assert.equal(history.framesAt(0)[1]?.node.disk.used, 4 * MB, "before the stop, its disk held the file and the spill");
    for (const at of [1, 2]) {
      const f = history.framesAt(at)[1]?.node;
      assert.ok(f);
      assert.equal(f.status, "gone");
      assert.equal(f.memory.used, 0, `step ${at}: no memory used`);
      assert.equal(f.disk.used, 0, `step ${at}: no disk used`);
    }

    // its series, at every step from the stop on: 0 in every span that starts at or
    // after the stop, for every metric; what came before it is still there, exactly
    for (const at of [1, 2]) {
      const m = b.metrics(at, spans, until);
      for (const k of ["cpu", "network_in", "network_out", "disk_read", "disk_write", "memory", "disk"] as const) {
        m[k].forEach((v, i) => { if (i * len >= t) assert.equal(v, 0, `step ${at}, ${k}, span ${i}`); });
      }
      const tot = totals(m, 1);
      close(tot.cpu, 8e6, `step ${at}: B's CPU up to the stop`);
      close(tot.network_in, MB * read, `step ${at}: B's table read up to the stop`);
      close(tot.network_out, MB * sent, `step ${at}: B's end of the transfer up to the stop`);
      assert.equal(tot.disk_write, 0, `step ${at}: the spill was after the stop`);
      assert.equal(Math.max(...m.memory), 2 * MB, `step ${at}: B's memory before the stop`);
      assert.equal(Math.max(...m.disk), MB, `step ${at}: the spill's disk space was reserved after the stop`);
      // every span that ends by the stop is as it was before the stop, for every
      // metric; and the memory and disk held from 8 ms are held up to the stop
      for (const k of ["cpu", "network_in", "network_out", "disk_read", "disk_write", "memory", "disk"] as const) {
        m[k].forEach((v, i) => { if ((i + 1) * len <= t) assert.equal(v, before.b[k][i], `step ${at}, ${k}, span ${i}: as before the stop`); });
      }
      const last = Math.floor(t / len) - 1, at8 = Math.floor(8e6 / len);
      assert.ok(last > at8, "spans between 8 ms and the stop");
      for (let i = at8; i <= Math.min(last + 1, spans - 1); i++) {
        assert.equal(m.memory[i], 2 * MB, `step ${at}, memory, span ${i}: held up to the stop`);
        assert.equal(m.disk[i], MB, `step ${at}, disk, span ${i}: held up to the stop`);
      }
    }
    // the step before the stop keeps what was known then, the work past it too
    close(totals(before.b, 1).cpu, 13e6, "before the stop: all 13 ms of B's CPU");
    assert.equal(Math.max(...before.b.disk), 4 * MB, "before the stop: the file and the spill");
    assert.deepEqual(b.metrics(0, spans, until), before.b, "step 0's series of B don't change");

    // the other node is not touched: A's series at every step are as before, with the
    // whole transfer in its network in (its unit ran, and its rows count)
    for (const at of [0, 1, 2]) assert.deepEqual(a.metrics(at, spans, until), before.a, `step ${at}: A's series`);
    close(totals(before.a, 1).network_in, MB, "A's network in holds the whole transfer");
  });

  test("its memory and disk drop to 0 at the stop's time, not at the loop's earlier time", () => {
    // a unit on a 1-core node holds 2 MB of memory and 1 MB of disk space from 5 ms,
    // and runs to 15 ms; the loop is still at 0 when the node is stopped at 10 ms
    const n = node(0, 1);
    const history = new History([n], () => null);
    const u = n.thread().begin(0);
    u.cpu(5e6);
    n.memory.reserve(2 * MB, "rows", "");
    n.diskSpace.reserve(MB, "a file", "");
    u.cpu(10e6);
    u.end(true);
    history.record({ ms: 0, kind: "run", text: "", node: 0, refs: {}, messages: [] }, new Set([0]));
    n.stop(10e6);
    history.record({ ms: 10, kind: "gone", text: "", node: 0, refs: {}, messages: [] }, new Set());
    // spans of 1 ms, up to 20 ms
    const held = (v: number) => [0, 0, 0, 0, 0, v, v, v, v, v, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const at of [0, 1]) {
      const m = n.metrics(at, 20, 20e6);
      assert.deepEqual(m.memory, at === 0 ? [...held(2 * MB).slice(0, 10), ...new Array(10).fill(2 * MB)] : held(2 * MB), `step ${at}: memory`);
      assert.deepEqual(m.disk, at === 0 ? [...held(MB).slice(0, 10), ...new Array(10).fill(MB)] : held(MB), `step ${at}: disk`);
    }
  });

  test("a node is stopped once, and then its accounts hold nothing: freeing more is a bug", () => {
    const n = node(0, 1);
    n.memory.reserve(MB, "rows", "");
    n.stop(0);
    assert.equal(n.up, false);
    assert.equal(n.memory.used, 0);
    assert.equal(n.memory.peak, MB, "the peak stays: the highest so far");
    assert.throws(() => n.stop(0), /stopped twice/);
    assert.throws(() => n.memory.release(MB), /only 0 are reserved/);
  });
});

describe("the series", () => {
  test("a piece of work spreads its bytes evenly over its time", () => {
    const log = new MetricsLog();
    log.book("network_in", 0, 4e9, 4000); // 1000 bytes a second for 4 s
    const m = log.series(0, 8, 8e9, 1);
    assert.deepEqual(m.network_in, [1000, 1000, 1000, 1000, 0, 0, 0, 0]);
    assert.equal(m.bucket_ms, 1000);
  });

  test("CPU: busy cores of all cores, split across spans", () => {
    const log = new MetricsLog();
    log.book("cpu", 0, 1.5e6, 0);
    log.book("cpu", 0.5e6, 1e6, 0);
    const m = log.series(0, 2, 2e6, 2);
    // span 0: 1 ms + 0.5 ms busy of 2 cores x 1 ms; span 1: 0.5 ms
    assert.deepEqual(m.cpu, [0.75, 0.25]);
  });

  test("work that took no time puts its bytes in its instant's span; at the end, in the last", () => {
    const log = new MetricsLog();
    log.book("disk_write", 3e9, 3e9, 500);
    log.book("disk_read", 4e9, 4e9, 100);
    const m = log.series(0, 4, 4e9, 1);
    assert.deepEqual(m.disk_write, [0, 0, 0, 500]);
    assert.deepEqual(m.disk_read, [0, 0, 0, 100]);
  });

  test("a span's memory is the highest used in it, and spans with no change keep the level", () => {
    const log = new MetricsLog();
    log.changed("memory", 0.5e9, 300);
    log.changed("memory", 1.5e9, 100);
    log.changed("memory", 3e9, 50); // right at the start of span 3
    assert.deepEqual(log.series(0, 4, 4e9, 1).memory, [300, 300, 100, 50]);
  });

  test("an account's change is never stamped before the one before it", () => {
    const log = new MetricsLog();
    log.changed("disk", 3e9, 200);
    log.changed("disk", 1e9, 0); // made later, by something whose time is earlier
    assert.deepEqual(log.series(0, 4, 4e9, 1).disk, [0, 0, 0, 200]);
  });

  test("no time passed: every series is zeros", () => {
    const m = new MetricsLog().series(0, 120, 0, 4);
    assert.equal(m.bucket_ms, 0);
    for (const xs of [m.cpu, m.network_in, m.network_out, m.disk_read, m.disk_write, m.memory, m.disk]) assert.deepEqual(xs, new Array(120).fill(0));
  });

  test("its rules: the step never goes back; a booking ends after it starts", () => {
    const log = new MetricsLog();
    log.recording(3);
    assert.throws(() => log.recording(2), /cannot go back from step 3 to step 2/);
    assert.throws(() => log.book("cpu", 5, 4, 0), /from 5 ns to 4 ns/);
  });
});
