// Join strategies from extensions (kostka.joins.register): one runs in a query on
// kostka's engine and is gone after uninstall; a duplicate name and a strategy without
// plan, build or probe are refused; an install that throws leaves none registered;
// anything but a KostkaError thrown by plan, build or probe (a generator's body
// included) is an ExtensionError naming the strategy and the extension's line; a
// KostkaError passes through; the strategy gets frozen copies of what the engine
// passes it. The reference documents kostka.joins.register, JoinStrategy and JoinInfo.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ExecutionError, ExtensionError } from "../../src/core/errors.ts";
import { Field, Literal } from "../../src/core/expr.ts";
import { joinStrategies } from "../../src/engines/kostka/engine.ts";
import { API_DOCS, API_TYPES } from "../../src/extend/api.ts";
import { ExtensionScope, installExtension } from "../../src/extend/extension.ts";
import { rows, tables } from "../helpers/db.ts";

const db = await tables({
  e: { columns: [["id", "int"], ["t", "int"]], rows: [[1, 5], [2, 15], [3, 25], [4, null]] },
  s: { columns: [["sid", "int"], ["lo", "int"], ["hi", "int"]], rows: [[10, 0, 10], [20, 10, 20], [30, 4, 16]] },
}, 2);
const SQL = "select e.id, s.sid from e left join s on s.lo <= e.t and e.t < s.hi order by e.id, s.sid";
const WANT = [[1, 10], [1, 30], [2, 20], [2, 30], [3, null], [4, null]];

const names = () => joinStrategies().map((s) => s.name);
const labels = async (sql: string) => {
  const st = db.compile(sql).start();
  await st.run();
  return (st.state() as unknown as { pipelines: { ops: { label: string }[] }[] }).pipelines.flatMap((p) => p.ops.map((o) => o.label));
};

/** Source registering one strategy `name` with the given method bodies; each sees
 * `kostka`, and its own arguments (join; rows, plan; index, row, plan). */
const oneStrategy = (name: string, { plan = "return {};", build = "return rows;", probe = "return index.map((_, i) => i);" } = {}) => `import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  kostka.joins.register({
    name: "${name}", doc: "a strategy of a test",
    plan(join) {
      ${plan}
    },
    build(rows, plan) {
      ${build}
    },
    probe(index, row, plan) {
      ${probe}
    },
  });
}
`;

/** Checks that `p` rejects with an ExtensionError whose message matches `re`. */
async function rejectsWith(p: Promise<unknown>, re: RegExp): Promise<ExtensionError> {
  let caught: unknown;
  await assert.rejects(p, (e) => {
    caught = e;
    return true;
  });
  assert.ok(caught instanceof ExtensionError, `an ExtensionError, not ${String(caught)}`);
  assert.match(caught.message, re);
  return caught;
}

describe("an extension's join strategy", () => {
  test("runs in a query on kostka's engine, with the same rows; uninstall removes it", async () => {
    const ext = await installExtension(oneStrategy("every_row"), "joins");
    try {
      assert.deepEqual(ext.joins, ["every_row"]);
      assert.deepEqual(names(), ["every_row"]);
      assert.ok((await labels(SQL)).includes("IndexedProbe(every_row, left)"));
      assert.deepEqual(await rows(db, SQL), WANT);
      assert.equal(joinStrategies()[0]?.extension, "joins", "the registered strategy names its extension");
    } finally {
      ext.uninstall();
    }
    assert.deepEqual(names(), []);
    assert.ok((await labels(SQL)).includes("HashProbe(left, 0 key(s))"));
  });

  test("a class's instance keeps its this", async () => {
    const source = `class Every {
  name = "classy";
  doc = "a class";
  plan() { return this.decide(); }
  decide() { return { all: true }; }
  build(rows) { return rows.length; }
  probe(n) { return Array.from({ length: n }, (_, i) => i); }
}
export default function install(kostka) {
  kostka.joins.register(new Every());
}`;
    const ext = await installExtension(source, "classy");
    try {
      assert.deepEqual(await rows(db, SQL), WANT);
    } finally {
      ext.uninstall();
    }
  });

  for (const method of ["plan", "build", "probe"] as const) {
    test(`whose ${method} throws a plain Error stops the query with an ExtensionError naming it and the line`, async () => {
      // line 7, 10 or 13 of the source: the method's body
      const line = { plan: 7, build: 10, probe: 13 }[method];
      const ext = await installExtension(oneStrategy("thrower", { [method]: `throw new Error("no ${method}");` }), "throws");
      try {
        const e = await rejectsWith(rows(db, SQL), new RegExp(`^${method} of join strategy thrower \\(extension throws, line ${line}\\) failed: no ${method}$`));
        assert.equal(e.line, line);
      } finally {
        ext.uninstall();
      }
    });
  }

  test("whose probe is a generator that throws as it runs: an ExtensionError too", async () => {
    const source = `export default function install(kostka) {
  kostka.joins.register({
    name: "gen", doc: "", plan: () => ({}), build: (rows) => rows,
    *probe(index) {
      yield 0;
      throw new RangeError("ran out");
    },
  });
}`;
    const ext = await installExtension(source, "gen");
    try {
      await rejectsWith(rows(db, SQL), /^probe of join strategy gen \(extension gen, line 6\) failed: ran out$/);
    } finally {
      ext.uninstall();
    }
  });

  test("that throws a KostkaError: the error passes through unchanged", async () => {
    const ext = await installExtension(oneStrategy("strict", { probe: `throw new kostka.errors.ExecutionError("not this row");` }), "strict");
    try {
      await assert.rejects(rows(db, SQL), (e) => e instanceof ExecutionError && !(e instanceof ExtensionError) && e.message === "not this row");
    } finally {
      ext.uninstall();
    }
  });

  test("whose probe returns no iterable, or an iterator that gives no number, is refused, naming it", async () => {
    const cases: [string, RegExp][] = [
      ["return 3;", /^probe of join strategy odd \(extension odd\) returned 3: return an array or another iterable of positions$/],
      ["return null;", /returned null: return an array/],
      ["return { [Symbol.iterator]: () => ({}) };", /returned an iterable whose iterator has no next\(\)/],
      ["return { [Symbol.iterator]: () => ({ next: () => 7 }) };", /returned an iterator whose next\(\) gave 7, not \{ value, done \}/],
      [`return ["0"];`, /^probe of join strategy odd \(extension odd\) gave the candidate "0", which is not a number/],
    ];
    for (const [probe, re] of cases) {
      const ext = await installExtension(oneStrategy("odd", { probe }), "odd");
      try {
        await rejectsWith(rows(db, SQL), re);
      } finally {
        ext.uninstall();
      }
    }
  });

  test("gets frozen copies: changing a row, a column or the join is a TypeError, and the engine's rows are untouched", async () => {
    for (const [method, body] of [["build", "rows[0][0] = 99;"], ["probe", "row[0] = 99;"], ["plan", "join.left[0].name = 'x';"], ["plan", "join.how = 'x';"]] as const) {
      const ext = await installExtension(oneStrategy("writer", { [method]: `${body} return null;` }), "writer");
      try {
        await rejectsWith(rows(db, SQL), new RegExp(`^${method} of join strategy writer \\(extension writer, line \\d+\\) failed: Cannot assign to read only property`));
      } finally {
        ext.uninstall();
      }
    }
    assert.deepEqual(await rows(db, SQL), WANT);
  });
});

describe("kostka.joins.register refuses", () => {
  test("a name that is a join strategy already, and leaves none of the extension's", async () => {
    const source = `export default function install(kostka) {
  const s = { name: "twice", doc: "", plan: () => null, build: () => null, probe: () => [] };
  kostka.joins.register(s);
  kostka.joins.register({ ...s });
}`;
    await rejectsWith(installExtension(source, "twice"), /^twice is already a join strategy; pick another name or uninstall the extension that added it$/);
    assert.deepEqual(names(), []);
  });

  test("a strategy without plan, build or probe, or with a bad name or doc, saying which", () => {
    const ok = { name: "x", doc: "d", plan: () => null, build: () => null, probe: () => [] };
    const cases: [unknown, RegExp][] = [
      [null, /registered a join strategy that is not an object: null/],
      [{ ...ok, name: "X-1" }, /registered a join strategy named "X-1": a name is lower case letters/],
      [{ ...ok, doc: 1 }, /registered a join strategy x with no doc/],
      [{ ...ok, plan: undefined }, /registered a join strategy x with no plan: give it plan\(join\), which returns a plan or null/],
      [{ ...ok, build: 3 }, /registered a join strategy x with no build: give it build\(rows, plan\)/],
      [{ ...ok, probe: "p" }, /registered a join strategy x with no probe: give it probe\(index, row, plan\)/],
    ];
    for (const [s, re] of cases) {
      const scope = new ExtensionScope("unit", () => null);
      assert.throws(() => scope.registerJoinStrategy(s), (e) => e instanceof ExtensionError && re.test(e.message), String(re));
      scope.close();
    }
    assert.deepEqual(names(), []);
  });

  test("a register once install returned, or once closed", () => {
    for (const end of [(s: ExtensionScope) => s.installed(), (s: ExtensionScope) => s.close()]) {
      const s = new ExtensionScope("late", () => null);
      end(s);
      assert.throws(() => s.registerJoinStrategy({ name: "late", doc: "", plan: () => null, build: () => null, probe: () => [] }),
        (e) => e instanceof ExtensionError && /registered a join strategy after install returned/.test(e.message));
      assert.deepEqual(names(), []);
    }
  });
});

describe("the scope's join strategies", () => {
  test("an install that throws after registering leaves none registered", async () => {
    const source = `export default function install(kostka) {
  kostka.joins.register({ name: "half_done", doc: "", plan: () => null, build: () => null, probe: () => [] });
  throw new Error("changed my mind");
}`;
    await rejectsWith(installExtension(source, "half"), /^half: install failed at line 3: changed my mind$/);
    assert.deepEqual(names(), []);
  });

  test("registerJoinStrategy records the strategy, and close removes it", () => {
    const s = new ExtensionScope("unit", () => null);
    const strategy = (name: string) => ({ name, doc: "d", plan: () => null, build: () => null, probe: () => [] });
    s.registerJoinStrategy(strategy("first"));
    s.registerJoinStrategy(strategy("second"));
    assert.deepEqual(s.joins, ["first", "second"]);
    assert.deepEqual(names(), ["first", "second"]);
    s.close();
    assert.deepEqual([s.joins, names()], [[], []]);
  });

  test("unregisterJoinStrategy of a strategy it did not register fails an assertion", () => {
    const s = new ExtensionScope("unit", () => null);
    s.registerJoinStrategy({ name: "own", doc: "d", plan: () => null, build: () => null, probe: () => [] });
    assert.throws(() => s.unregisterJoinStrategy("other"), /internal error: the scope of unit unregisters the join strategy 'other', which it did not register/);
    s.unregisterJoinStrategy("own");
    assert.throws(() => s.unregisterJoinStrategy("own"), /internal error/, "nor twice");
    s.close();
    assert.deepEqual(names(), []);
  });

  test("the wrapped plan gets a frozen copy of the join, with copies of its fields", () => {
    const s = new ExtensionScope("unit", () => null);
    let seen: unknown = null;
    s.registerJoinStrategy({ name: "looks", doc: "d", plan: (j: unknown) => ((seen = j), null), build: () => null, probe: () => [] });
    try {
      const left = [new Field("a", "x", 1, "int")];
      const join = { how: "inner" as const, condition: new Literal(true, "bool"), left, right: [], leftRows: 1, rightRows: 1, workers: 1 };
      assert.equal(joinStrategies()[0]?.plan(join), null);
      const got = seen as typeof join;
      assert.ok(Object.isFrozen(got) && Object.isFrozen(got.left) && Object.isFrozen(got.left[0]));
      assert.notEqual(got.left[0], left[0], "a copy of the field");
      assert.equal(got.left[0]?.label(), "a.x#1");
      assert.equal(got.condition, join.condition, "the condition is the domain's own (immutable)");
    } finally {
      s.close();
    }
  });
});

test("the reference documents kostka.joins.register, JoinStrategy and JoinInfo", () => {
  const doc = API_DOCS.find((d) => d.name === "joins.register");
  assert.ok(doc && /JoinStrategy/.test(doc.signature) && /\bfirst\b/.test(doc.doc));
  for (const name of ["JoinStrategy", "JoinInfo"]) {
    const t = API_TYPES.find((d) => d.name === name);
    assert.ok(t, name);
  }
  const strategy = API_TYPES.find((d) => d.name === "JoinStrategy");
  for (const field of ["name", "doc", "plan", "build", "probe"]) assert.match(strategy?.signature ?? "", new RegExp(`\\b${field}\\b`), field);
  const info = API_TYPES.find((d) => d.name === "JoinInfo");
  for (const field of ["how", "condition", "left", "right", "leftRows", "rightRows", "workers"]) assert.match(info?.signature ?? "", new RegExp(`\\b${field}\\b`), field);
});
