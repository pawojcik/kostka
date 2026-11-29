// Every node's metrics in the state of an execution, in every engine (nodes-as-
// machines, task 07):
// - at every step, each node's series are exact: CPU times cores times the span's
//   length sums to the CPU of the units that ran on it up to then, each byte rate
//   times the span's length to the node's bytes then, and the highest memory and disk
//   values are the node's peaks then;
// - under cpu: "model", two runs of a query give the same metrics at every step;
// - a query on an empty table gives every node series of zeros.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openDatabase } from "../../src/node.ts";
import { QUERIES as SAMPLE } from "../../src/loaders/sample/queries.ts";
import type { ClusterInput } from "../../src/cluster/config.ts";
import type { ExecState } from "../../src/execution/engine.ts";

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const close = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)), `${what}: ${actual}, expected ${expected}`);

/** Checks every node's series of state `st` against its frame and its units. */
function exact(st: ExecState, what: string): void {
  for (const n of st.nodes) {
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
    for (const r of runs) {
      test(`${engine}, ${r.what}: at every step, each node's series are exact`, async () => {
        const e = db.compile(r.sql, { engine, cluster: r.cluster }).start();
        await e.run();
        const last = e.state();
        assert.ok(last.nodes.every((n) => n.bytes.network_in > 0), "every node read over the network");
        if (r.what === "a sort that spills") assert.ok(last.nodes.some((n) => n.bytes.disk_written > 0), "a node wrote to its disk");
        for (let at = 0; at < e.events.length; at++) exact(e.state(at), `${engine}, ${r.what}`);
      });
    }

    test(`${engine}: under cpu: "model", two runs give the same metrics at every step`, async () => {
      const run = async () => {
        const e = db.compile(s1, { engine, cluster: { nodes: 2, cores: 2, cpu: "model" } }).start();
        await e.run();
        return Array.from({ length: e.events.length }, (_, at) => e.state(at).nodes.map((n) => n.metrics));
      };
      const a = await run(), b = await run();
      assert.ok(a.length > 10, "the query has steps");
      assert.deepEqual(a, b);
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
