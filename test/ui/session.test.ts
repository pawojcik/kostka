import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AnalysisError, ExtensionError } from "../../src/core/errors.ts";
import { lookupFunction } from "../../src/core/functions/index.ts";
import { openDatabase } from "../../src/node.ts";
import { Session } from "../../src/ui/session.ts";
import { defaultOptions } from "../../src/ui/app/store.ts";
import type { Database } from "../../src/api/database.ts";

let sampleDb: Promise<Database> | undefined;
/** The sample's users and orders, generated once for this file (it takes about half a
 * second), for the tests that only run queries over them. A test that loads tables
 * itself, or creates one, makes its own Database. */
const sample = (): Promise<Database> => (sampleDb ??= (async () => {
  const db = openDatabase();
  await db.loadSample();
  return db;
})());

describe("workbench session", () => {
  test("tables, compile, step and history; states are structured-cloneable", async () => {
    const s = new Session(openDatabase());
    await s.loadSample();
    assert.deepEqual(s.tables().map((t) => t.name), ["orders", "users"]);
    assert.deepEqual(Object.keys(s.schema()), ["orders", "users"]);
    const t = await s.table("users");
    assert.equal(t.rows.length, 50);
    assert.equal(t.total, 2000);
    assert.deepEqual(s.check("select nope from users"), [{ from: 7, to: 11, message: "unknown column 'nope'; available: users.id, users.name, users.city, users.active" }]);
    assert.deepEqual(s.check("select id from users"), []);
    const { plans, state } = s.compile("q0", "select city, count(*) n from users join orders on users.id = orders.user_id group by city order by n desc", { cluster: { nodes: 2 } });
    assert.equal(plans.optimized.kind, "Sort");
    assert.ok(plans.steps.length > 0);
    structuredClone(plans);
    structuredClone(state);
    const c = s.compile("q1", "select city, count(*) n from users join orders on users.id = orders.user_id group by city order by n desc", { cluster: { nodes: 2 } });
    assert.equal(c.events[0]!.kind, "start");
    let known = c.total;
    // Step moves one step on, running the simulation only when it must
    const a = await s.step("q1", c.at, known);
    assert.equal(a.at, c.at + 1);
    assert.equal((a.state as any).event.seq, a.at);
    known += a.events.length;
    const back = await s.step("q1", 0, known);
    assert.equal(back.at, 1);
    assert.equal(back.events.length, 0, "nothing ran: step 1 was already there");
    const sp = await s.next("q1", a.at, known);
    assert.equal((sp.state as any).event.kind, "process");
    known += sp.events.length;
    await s.wave("q1", known);
    const gone = await s.stopNode("q1", 1, 0);
    assert.ok(gone.events.some((e: any) => e.kind === "worker_gone"));
    assert.equal((gone.state as any).nodes[1].status, "gone");
    const r = await s.run("q1", 0);
    assert.equal(r.events.length, r.total, "all steps, from the first");
    assert.ok(r.events.some((e: any) => e.messages.some((m: any) => m.type === "AddSplits")));
    const st = r.state as any;
    assert.ok(st.done);
    assert.equal(st.result.total, 13); // 12 cities and NULL
    assert.ok(st.pipelines.some((p: any) => p.ops.some((o: any) => o.node !== null)));
    structuredClone(st);
    // every state has the engine and the shared fields, and is plain data (ADR 0001)
    for (let at = 0; at < r.total; at += 5) {
      const x = s.state("q1", at);
      for (const k of ["engine", "at", "events", "event", "done", "failed", "elapsed_ms", "next", "cluster", "nodes", "units", "result_rows", "error", "result"]) assert.ok(k in x, `${k} at step ${at}`);
      assert.equal(x.engine, "kostka");
      assert.equal(x.nodes.length, 2);
      assert.deepEqual(structuredClone(x), x);
    }
    // a plan node's id is the same in the plan tree and in the operators that run it
    const ids = new Set<number>();
    const walk = (n: any) => { ids.add(n.id); n.children.forEach(walk); };
    walk(plans.optimized);
    assert.ok(st.pipelines.every((p: any) => p.ops.every((o: any) => o.node === null || ids.has(o.node))));
    const first = s.state("q1", 0) as any;
    assert.equal(first.units_run, 0);
    assert.equal(first.result.total, 0);
    structuredClone(first);
  });

  test("the Spark-style engine through the Session: steps, next task, a stopped node; plain data", async () => {
    const s = new Session(await sample());
    const info = s.info();
    assert.deepEqual(info.engines.map((e) => e.name), ["kostka", "spark"]);
    assert.ok(info.examples.some((e) => e.id === "s3" && e.dataset === "Sample"), "the sample's third example");
    const c = s.compile("q", "select u.name, count(*) orders from orders o join users u on o.user_id = u.id where u.city = 'Gdansk' group by u.name", { engine: "spark", cluster: { nodes: 2, cores: 2 } });
    assert.equal(c.plans.engine, "spark");
    assert.match(c.plans.explain, /BroadcastHashJoin/);
    assert.equal(c.events[0]!.kind, "SQLExecutionStart");
    const t = await s.next("q", c.at, c.total);
    assert.equal((t.state as any).event.kind, "TaskRan");
    const gone = await s.stopNode("q", 1, 0);
    assert.ok(gone.events.some((e: any) => e.kind === "ExecutorLost"));
    const r = await s.run("q", 0);
    const st = r.state as any;
    assert.ok(st.done, st.error);
    assert.equal(st.engine, "spark");
    assert.ok(st.jobs.length === 2 && st.stages.length === 3 && st.tasks.length > 0 && st.ops.length > 0);
    assert.equal(st.nodes[0].cores, 2);
    assert.equal(st.nodes[0].threads.length, 2, "a thread per task slot");
    for (let at = 0; at < r.total; at += 7) {
      const x = s.state("q", at);
      assert.equal(x.engine, "spark");
      assert.deepEqual(structuredClone(x), x);
    }
  });

  test("a failing query reports its error in the state", async () => {
    const s = new Session(await sample());
    s.compile("q", "select id + 9007199254740990 + id from users", {});
    const { state } = await s.run("q");
    assert.match((state as any).error, /overflow/);
  });

  test("createMissingTables creates a tutorial's tables that are missing, in their files, and leaves one that exists as it is", async () => {
    const s = new Session(openDatabase());
    await s.loadSample();
    const fileRows = s.db.fileRows;
    const slots = { name: "slots", columns: [["n", "int"], ["label", "string"]] as const, rows: [[1, "a"], [2, "b"], [3, null]], fileRows: 2 };
    const users = { name: "users", columns: [["n", "int"]] as const, rows: [[1]] };
    assert.deepEqual(await s.createMissingTables([slots, users]), ["slots"], "only the missing one");
    assert.deepEqual(s.db.describe("slots").columns.map((c) => `${c.name} ${c.type}`), ["n int", "label string"]);
    assert.deepEqual(s.db.files("slots").map((f) => f.rowCount), [2, 1], "in files of its fileRows");
    assert.equal(s.db.fileRows, fileRows, "the Database's own setting is as it was");
    assert.equal(s.db.files("users").reduce((n, f) => n + f.rowCount, 0), 2000, "users kept its rows, and got none of the tutorial's");
    assert.deepEqual(s.db.describe("users").columns.map((c) => c.name), ["id", "name", "city", "active"]);
    // again: both exist now, so nothing is created and slots keeps its version
    const version = s.db.describe("slots").version;
    assert.deepEqual(await s.createMissingTables([slots, users]), []);
    assert.equal(s.db.describe("slots").version, version);
    assert.deepEqual(await s.createMissingTables([]), []);
  });

  describe("the reader's extension", () => {
    /** An extension registering `name`(x int) → int, which gives x + `add`. */
    const fn = (name: string, add: number) => `kostka.functions.register({
    name: "${name}", category: "math", doc: "x + ${add}", signature: "${name}(x int) → int",
    resolve: kostka.functions.overloads([{ args: ["int"], returns: "int", impl: (x) => (x as number) + ${add} }]),
  });`;
    const extension = (...fns: string[]) => `export default function install(kostka) {\n  ${fns.join("\n  ")}\n}`;
    const FIRST = extension(fn("only_first", 1), fn("both", 10));
    const SECOND = extension(fn("only_second", 2), fn("both", 20));

    /** The rows of `sql` through the Session (compile and run), or its error. */
    const rows = async (s: Session, sql: string) => {
      s.compile("x", sql);
      const { state } = await s.run("x");
      assert.equal(state.error, null);
      return state.result.rows;
    };
    const listed = (s: Session) => s.info().functions.filter((f) => ["only_first", "only_second", "both"].includes(f.name));

    test("installing a second version removes the first one's functions; its own work in queries", async () => {
      const s = new Session(await sample());
      try {
        assert.deepEqual(await s.installExtension(FIRST, "ext"), { name: "ext", functions: ["only_first", "both"], rules: [], joins: [] });
        assert.deepEqual(await rows(s, "select only_first(id), both(id) from users where id = 1"), [[2, 11]]);
        assert.deepEqual(await s.installExtension(SECOND, "ext"), { name: "ext", functions: ["only_second", "both"], rules: [], joins: [] });
        assert.throws(() => s.compile("x", "select only_first(id) from users"), (e) => e instanceof AnalysisError && /unknown function 'only_first'/.test(e.message));
        assert.deepEqual(await rows(s, "select only_second(id), both(id) from users where id = 1"), [[3, 21]]);
      } finally {
        s.uninstallExtension();
      }
      assert.equal(lookupFunction("only_second"), undefined);
    });

    test("info().functions lists its functions with their signatures while it is installed, and not after", async () => {
      const s = new Session(openDatabase());
      assert.deepEqual(listed(s), []);
      await s.installExtension(FIRST, "ext");
      assert.deepEqual(listed(s), [
        { name: "only_first", doc: "x + 1", signature: "only_first(x int) → int", kind: "function" },
        { name: "both", doc: "x + 10", signature: "both(x int) → int", kind: "function" },
      ]);
      await s.installExtension(SECOND, "ext");
      assert.deepEqual(listed(s).map((f) => f.signature), ["only_second(x int) → int", "both(x int) → int"]);
      s.uninstallExtension();
      assert.deepEqual(listed(s), []);
      s.uninstallExtension(); // with none installed, nothing to do
      assert.deepEqual(listed(s), []);
    });

    test("a failed install rejects with the ExtensionError and leaves none installed, not even the one before", async () => {
      const s = new Session(openDatabase());
      await s.installExtension(FIRST, "ext");
      await assert.rejects(s.installExtension("export default function install(kostka) {\n  kostka.functions.register(;\n}", "ext"),
        (e) => e instanceof ExtensionError && /^ext does not parse: line 2/.test(e.message));
      assert.deepEqual(listed(s), []);
      assert.equal(lookupFunction("only_first"), undefined);
      // and the next install works, with nothing left to uninstall first
      await s.installExtension(SECOND, "ext");
      assert.deepEqual(listed(s).map((f) => f.name), ["only_second", "both"]);
      s.uninstallExtension();
    });

    test("its rule is in info().rules, marked as its; a new query tab selects it; the plan steps show its rewrite", async () => {
      // adds a TRUE conjunct to a Filter directly on a Scan, once
      const RULE = `export default function install(kostka) {
  const { Filter, Scan, filter, rewritePlan } = kostka.plan;
  const { Literal, and, conjuncts, literal } = kostka.expr;
  kostka.rules.register({ name: "add_true", doc: "adds TRUE", apply: (plan) => rewritePlan(plan, (node) =>
    node instanceof Filter && node.child instanceof Scan && !conjuncts(node.condition).some((c) => c instanceof Literal)
      ? filter(node.child, and(node.condition, literal(true, "bool"))) : null) }, { before: "file_pruning" });
}`;
      const s = new Session(await sample());
      const builtIn = s.info().rules;
      assert.deepEqual(builtIn.map((r) => [r.name, r.extension]), [
        ["filter_pushdown", null], ["file_pruning", null], ["join_reorder", null], ["projection_pushdown", null], ["topn", null],
      ]);
      assert.equal(builtIn[0]?.cls, "FilterPushdown");
      try {
        assert.deepEqual(await s.installExtension(RULE, "ext"), { name: "ext", functions: [], rules: ["add_true"], joins: [] });
        const info = s.info();
        assert.deepEqual(info.rules.map((r) => r.name), ["filter_pushdown", "add_true", "file_pruning", "join_reorder", "projection_pushdown", "topn"]);
        assert.deepEqual(info.rules[1], { name: "add_true", doc: "adds TRUE", cls: null, extension: "ext" });
        // a new query tab compiles with every rule info lists
        const options = defaultOptions(structuredClone(info));
        assert.ok(options.rules.includes("add_true"));
        const { plans } = s.compile("x", "select id from users where id < 3", { rules: options.rules });
        const steps = plans.steps.filter((t) => t.rule === "add_true");
        assert.equal(steps.length, 1);
        assert.ok(JSON.stringify(steps[0]?.tree).includes("AND TRUE"), "its step's plan has the TRUE conjunct");
        assert.ok(plans.timings.some((t) => t.rule === "add_true"));
      } finally {
        s.uninstallExtension();
      }
      assert.deepEqual(s.info().rules, builtIn);
    });
  });
});
