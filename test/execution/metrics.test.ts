// Every node's metrics in the state of an execution, in every engine (nodes-as-
// machines, task 07):
// - at every step, each node's series are exact: CPU times cores times the span's
//   length sums to the CPU of the units that ran on it up to then, each byte rate
//   times the span's length to the node's bytes then, and the highest memory and disk
//   values are the node's peaks then;
// - under cpu: "model", two runs of a query give the same metrics at every step;
// - a query on an empty table gives every node series of zeros;
// - a node stopped while it holds blocks on its disk (task 09) shows 0 memory and disk
//   used from the stop on, and its series are 0 in every span from the stop's time
//   on, at every later step; the other nodes' series stay exact, and the query
//   returns the same rows as without the stop. It stops after 1 to 11 steps (those
//   before the query is done).
// The local test tier runs each kind of check with one engine, and the full tier with
// both: kostka for the exact series of the sort that spills and for two runs giving
// the same metrics, the Spark-style engine for the stopped node (after 4 steps), and
// both for the empty table.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDatabase } from "../../src/node.ts";
import { QUERIES as SAMPLE } from "../../src/loaders/sample/queries.ts";
import type { ClusterInput } from "../../src/cluster/config.ts";
import type { ExecState } from "../../src/execution/engine.ts";
import { stepsToDone } from "../helpers/steps.ts";
import { full, pick } from "../helpers/tier.ts";

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const close = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)), `${what}: ${actual}, expected ${expected}`);

/** Checks every node's series of state `st` against its frame and its units (only
 * the nodes that are up, if `up`). */
function exact(st: ExecState, what: string, up = false): void {
  for (const n of st.nodes) {
    if (up && n.status !== "up") continue;
    const m = n.metrics, at = `${what}, step ${st.at}, node ${n.node}`;
    assert.equal(m.cpu.length, 120, `${at}: 120 spans`);
    close(m.bucket_ms * 120, st.elapsed_ms, `${at}: the spans cover 0 to the elapsed time`);
    const s = m.bucket_ms / 1e3;
    const cpu = sum(st.units.filter((u) => u.node === n.node).flatMap((u) => u.segments.filter(([k]) => k === "cpu").map(([, a, b]) => b - a)));
    close(sum(m.cpu) * n.cores * m.bucket_ms, cpu, `${at}: CPU ms`);
    close(sum(m.network_in) * s, n.bytes.network_in, `${at}: network in`);
    close(sum(m.network_out) * s, n.bytes.network_out, `${at}: network out`);
    close(sum(m.disk_read) * s, n.bytes.disk_read, `${at}: disk read`);
    close(sum(m.disk_write) * s, n.bytes.disk_written, `${at}: disk write`);
    assert.equal(Math.max(...m.memory), n.memory.peak, `${at}: the memory peak`);
    assert.equal(Math.max(...m.disk), n.disk.peak, `${at}: the disk peak`);
  }
}

describe("every node's metrics, in every engine", async () => {
  const db = openDatabase();
  await db.loadSample();
  const s1 = SAMPLE.find((q) => q.id === "s1")?.sql ?? "";
  const runs: readonly { sql: string; cluster: ClusterInput; what: string }[] = [
    { sql: s1, cluster: { nodes: 2, cores: 2, cpu: "model" }, what: "a join on 2 nodes" },
    // little memory: the sort spills to disk
    { sql: "select * from orders order by amount, id", cluster: { nodes: 2, cores: 1, memoryMB: 0.5, cpu: "model" }, what: "a sort that spills" },
  ];

  for (const engine of db.engines.names()) {
    // the local tier checks the sort that spills only, with kostka only
    for (const r of pick(runs, [1])) {
      if (full || engine === "kostka") test(`${engine}, ${r.what}: at every step, each node's series are exact`, async () => {
        const e = db.compile(r.sql, { engine, cluster: r.cluster }).start();
        await e.run();
        const last = e.state();
        assert.ok(last.nodes.every((n) => n.bytes.network_in > 0), "every node read over the network");
        if (r.what === "a sort that spills") assert.ok(last.nodes.some((n) => n.bytes.disk_written > 0), "a node wrote to its disk");
        for (let at = 0; at < e.events.length; at++) exact(e.state(at), `${engine}, ${r.what}`);
      });
    }

    // the local tier: kostka only
    if (full || engine === "kostka") test(`${engine}: under cpu: "model", two runs give the same metrics at every step`, async () => {
      const run = async () => {
        const e = db.compile(s1, { engine, cluster: { nodes: 2, cores: 2, cpu: "model" } }).start();
        await e.run();
        return Array.from({ length: e.events.length }, (_, at) => e.state(at).nodes.map((n) => n.metrics));
      };
      const a = await run(), b = await run();
      assert.ok(a.length > 10, "the query has steps");
      assert.deepEqual(a, b);
    });

    // the local tier: the Spark-style engine only
    if (full || engine === "spark") test(`${engine}: a node stopped while its disk holds blocks shows nothing after the stop, in its frame and its series`, async () => {
      const sql = "select * from orders order by amount, id", cluster: ClusterInput = { nodes: 2, cores: 1, memoryMB: 0.5, cpu: "model" };
      const SERIES = ["cpu", "network_in", "network_out", "disk_read", "disk_write", "memory", "disk"] as const;
      const want = await db.compile(sql, { engine, cluster }).start().run();
      // the spans that start at or after time `t` (ms), with room for rounding
      const after = (m: { bucket_ms: number }, i: number, t: number) => i * m.bucket_ms >= t + 1e-9 * Math.max(1, t);
      // a stop at a time its node had booked work past (units run ahead of the loop)
      let ahead = 0;
      // a stop whose first step has the same spans as the step before it, so the two
      // can be compared span by span
      let compared = 0;
      // stop, at many steps, a node whose disk holds blocks then; the local tier (the
      // Spark-style engine only) stops once, where the node has work booked past the
      // stop: after 4 steps
      const done = await stepsToDone(db.compile(sql, { engine, cluster }).start());
      const stops = pick(Array.from({ length: 11 }, (_, i) => i + 1).filter((k) => k < done), (k) => k === 4);
      let reached = 0;
      for (const k of stops) {
        const e = db.compile(sql, { engine, cluster }).start();
        for (let i = 0; i < k; i++) await e.step();
        assert.ok(!e.done, `running after ${k} steps`);
        reached++;
        const gone = e.state().nodes.findIndex((n) => n.disk.used > 0);
        if (gone < 0) continue;
        const stopped = e.events.length; // the first step from the stop on
        e.stopNode(gone);
        assert.deepEqual(await e.run(), want, `stopped node ${gone} after ${k} steps: the same rows as without the stop`);
        const t = e.events[stopped]?.ms;
        assert.ok(t !== undefined, "a step after the stop");
        const pre = e.state(stopped - 1).nodes[gone]?.metrics;
        assert.ok(pre);
        if (t > 0 && SERIES.some((s) => pre[s].some((v, i) => v > 0 && after(pre, i, t)))) ahead++;
        // what came before the stop is as it was: every span that ends by the stop
        // (with room for rounding) holds what it held in the step before the stop
        const first = e.state(stopped).nodes[gone]?.metrics;
        assert.ok(first);
        if (t > 0 && first.bucket_ms === pre.bucket_ms) {
          compared++;
          for (const s of SERIES) first[s].forEach((v, i) => { if ((i + 1) * pre.bucket_ms <= t * (1 - 1e-9)) assert.equal(v, pre[s][i], `stopped after ${k} steps: ${s}, span ${i}, as before the stop`); });
        }
        for (let at = 0; at < e.events.length; at++) {
          const st = e.state(at), n = st.nodes[gone];
          assert.ok(n);
          // the nodes that are up are not cut: their series stay exact
          exact(st, `${engine}, stopped node ${gone} after ${k} steps`, true);
          if (at < stopped) continue;
          const where = `stopped after ${k} steps; step ${at}, node ${gone}`;
          assert.equal(n.status, "gone", where);
          assert.equal(n.memory.used, 0, `${where}: no memory used`);
          assert.equal(n.disk.used, 0, `${where}: no disk used`);
          for (const s of SERIES) n.metrics[s].forEach((v, i) => { if (after(n.metrics, i, t)) assert.equal(v, 0, `${where}: ${s}, span ${i}`); });
        }
      }
      assert.equal(reached, stops.length, "stopped after every number of steps picked");
      assert.ok(ahead > 0, "some stop came while its node had work booked past it");
      assert.ok(compared > 0, "some stop's spans were compared with the step before it");
    });

    test(`${engine}: a query on an empty table gives every node series of zeros`, async () => {
      const empty = openDatabase();
      await empty.createTable("t", [["x", "int"]]);
      const e = empty.compile("select x, count(*) from t group by x", { engine, cluster: { nodes: 2, cpu: "model" } }).start();
      assert.deepEqual(await e.run(), []);
      for (let at = 0; at < e.events.length; at++) {
        for (const n of e.state(at).nodes) {
          const m = n.metrics;
          for (const xs of [m.cpu, m.network_in, m.network_out, m.disk_read, m.disk_write, m.memory, m.disk]) assert.deepEqual(xs, new Array(120).fill(0), `step ${at}, node ${n.node}`);
        }
      }
    });
  }
});
