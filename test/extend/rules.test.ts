// Optimizer rules from extensions (kostka.rules.register): a rule runs at its place in
// the list, on a query compiled for either engine, and is gone after uninstall; every
// break of the Rule contract is an ExtensionError naming the rule; a KostkaError it
// throws passes through; bad names and places are refused; a failed install leaves no
// rule. Also the scope's rule methods without the loader.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ExecutionError, ExtensionError } from "../../src/core/errors.ts";
import { ExtensionScope, installExtension } from "../../src/extend/extension.ts";
import { API_DOCS } from "../../src/extend/api.ts";
import { BUILT_IN_RULES, allRules } from "../../src/sql/optimizer/rules.ts";
import { explain } from "../../src/sql/plan.ts";
import { rows, tables } from "../helpers/db.ts";

const ENGINES = ["kostka", "spark"] as const;
const BUILT_INS = ["filter_pushdown", "file_pruning", "join_reorder", "projection_pushdown", "topn"];
const SQL = "select x from t where x > 1 order by x";

const db = await tables({ t: { columns: [["x", "int"], ["y", "string"]], rows: [[1, "a"], [2, "b"], [3, "c"], [null, "d"]] } }, 2);

const ruleNames = () => allRules().map((r) => r.name);

/** Source registering one rule `name` whose apply body is `body` (it sees `plan` and
 * `kostka`), with `options` (a JS expression) as its options. */
const oneRule = (name: string, body: string, options = "undefined") => `import type { Kostka } from "kostka";

export default function install(kostka: Kostka): void {
  kostka.rules.register({
    name: "${name}", doc: "a rule of a test",
    apply(plan) {
      ${body}
    },
  }, ${options});
}
`;

/** Adds a TRUE conjunct to every Filter that sits directly on a Scan and has no
 * literal conjunct yet; so it changes the plan once, and then reaches its fixpoint. */
const ADD_TRUE = `const { Filter, Scan, filter, rewritePlan } = kostka.plan;
      const { Literal, and, conjuncts, literal } = kostka.expr;
      return rewritePlan(plan, (node) => node instanceof Filter && node.child instanceof Scan
        && !conjuncts(node.condition).some((c) => c instanceof Literal)
        ? filter(node.child, and(node.condition, literal(true, "bool"))) : null);`;

/** The rules' first passes, in the order `optimize` ran them. */
function order(sql: string, engine: string): string[] {
  const seen: string[] = [];
  for (const t of db.compile(sql, { engine }).timings) if (!seen.includes(t.rule)) seen.push(t.rule);
  return seen;
}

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

describe("an extension's rule", () => {
  test("runs just before the built-in it names, or after all of them, on both engines; uninstall removes it", async () => {
    const source = `export default function install(kostka) {
  const add = { name: "add_true", doc: "adds TRUE", apply(plan) {
    ${ADD_TRUE}
  } };
  kostka.rules.register(add, { before: "file_pruning" });
  kostka.rules.register({ name: "at_the_end", doc: "does nothing", apply: (plan) => ({ plan, changed: false }) });
}`;
    const ext = await installExtension(source, "order");
    try {
      assert.deepEqual(ext.rules, ["add_true", "at_the_end"]);
      assert.deepEqual(ruleNames(), ["filter_pushdown", "add_true", "file_pruning", "join_reorder", "projection_pushdown", "topn", "at_the_end"]);
      for (const engine of ENGINES) {
        assert.deepEqual(order(SQL, engine), ["filter_pushdown", "add_true", "file_pruning", "join_reorder", "projection_pushdown", "topn", "at_the_end"], engine);
        const q = db.compile(SQL, { engine });
        // it changed the plan once, after filter_pushdown, and its step shows it
        const steps = q.trace.filter((t) => t.rule === "add_true");
        assert.equal(steps.length, 1, engine);
        assert.ok(steps[0] && /Filter .* AND TRUE\)/.test(explain(steps[0].plan)), `${engine}: the step's plan has the TRUE conjunct: ${steps[0] && explain(steps[0].plan)}`);
        assert.ok(q.trace.findIndex((t) => t.rule === "add_true") > q.trace.findIndex((t) => t.rule === "filter_pushdown"), engine);
        assert.deepEqual(await rows(db, SQL, { engine }), [[2], [3]], `${engine}: the same rows`);
      }
    } finally {
      ext.uninstall();
    }
    assert.deepEqual(ruleNames(), BUILT_INS);
    for (const engine of ENGINES) assert.deepEqual(order(SQL, engine), BUILT_INS, engine);
  });

  test("that throws a plain Error stops the compile with an ExtensionError naming the rule and the line", async () => {
    // line 7 of the source is the throw
    const ext = await installExtension(oneRule("thrower", `throw new Error("out of ideas");`), "throws");
    try {
      for (const engine of ENGINES) {
        const e = await rejectsWith(db.query(SQL, { engine }), /^rule thrower \(extension throws, line 7\) failed: out of ideas$/);
        assert.equal(e.line, 7);
      }
    } finally {
      ext.uninstall();
    }
  });

  test("that throws a KostkaError: the error passes through unchanged", async () => {
    const ext = await installExtension(oneRule("strict", `throw new kostka.errors.ExecutionError("not on my plan");`), "strict");
    try {
      await assert.rejects(db.query(SQL), (e) => e instanceof ExecutionError && !(e instanceof ExtensionError) && e.message === "not on my plan");
    } finally {
      ext.uninstall();
    }
  });

  test("that returns no { plan, changed } with a plan node is refused, naming the rule", async () => {
    const bodies: [string, RegExp][] = [
      ["return undefined;", /^rule bad_result \(extension result\) returned undefined: return \{ plan, changed \}$/],
      ["return plan;", /returned no \{ plan, changed \} with a plan node/],
      [`return { plan: "a plan", changed: true };`, /returned no \{ plan, changed \} with a plan node/],
      ["return { plan, changed: 1 };", /returned no \{ plan, changed \} with a plan node/],
    ];
    for (const [body, re] of bodies) {
      const ext = await installExtension(oneRule("bad_result", body), "result");
      try {
        await rejectsWith(db.query(SQL), re);
      } finally {
        ext.uninstall();
      }
    }
  });

  test("that returns a plan with other output columns is refused, naming the rule", async () => {
    // the root is a Project of x over a Filter that outputs x and y
    const ext = await installExtension(oneRule("drop_project", "return { plan: plan.children()[0], changed: true };", `{ before: "filter_pushdown" }`), "columns");
    try {
      await rejectsWith(db.query("select x from t where x > 1"), /^rule drop_project \(extension columns\) returned a plan whose output columns are \[x#\d+, y#\d+\], not \[x#\d+\] as in the plan it was given/);
    } finally {
      ext.uninstall();
    }
  });

  test("that changes the plan it was given is refused, naming the rule", async () => {
    // sets a Filter's condition in place, which only an extension's untyped code can do
    const body = `const visit = (n) => {
        if (n instanceof kostka.plan.Filter) n.condition = kostka.expr.literal(true, "bool");
        n.children().forEach(visit);
      };
      visit(plan);
      return { plan, changed: false };`;
    const ext = await installExtension(oneRule("in_place", body), "mutates");
    try {
      await rejectsWith(db.query(SQL), /^rule in_place \(extension mutates\) changed the plan it was given: never change a node/);
    } finally {
      ext.uninstall();
    }
  });

  test("that never stops reporting changed is an ExtensionError, not an internal error", async () => {
    const ext = await installExtension(oneRule("restless", "return { plan, changed: true };"), "restless");
    try {
      await rejectsWith(db.query(SQL), /^rule restless \(extension restless\) still reported changed after 100 passes: return changed: false when there is nothing left to do$/);
    } finally {
      ext.uninstall();
    }
  });
});

describe("registering a rule", () => {
  test("the reference names the built-in rules a before can name, in their order", () => {
    // written out in API_DOCS, so that the page does not bundle the rules themselves
    const doc = API_DOCS.find((d) => d.name === "rules.register")?.doc ?? "";
    assert.ok(doc.includes(`(${BUILT_IN_RULES.map((r) => r.name).join(", ")})`), doc);
  });

  test("refuses a name that is a rule already, built in or another extension's", async () => {
    await rejectsWith(installExtension(oneRule("topn", "return { plan, changed: false };"), "clash"), /^topn is already a rule; pick another name/);
    const first = await installExtension(oneRule("mine", "return { plan, changed: false };"), "first");
    try {
      await rejectsWith(installExtension(oneRule("mine", "return { plan, changed: false };"), "second"), /^mine is already a rule/);
    } finally {
      first.uninstall();
    }
    assert.deepEqual(ruleNames(), BUILT_INS);
  });

  test("refuses a name that is not lower case letters, digits and _", async () => {
    for (const name of ["Pruning", "my-rule", "9lives", ""]) {
      await rejectsWith(installExtension(oneRule(name, "return { plan, changed: false };"), "named"), /registered a rule named ".*": a name is lower case letters, digits and _/);
    }
    assert.deepEqual(ruleNames(), BUILT_INS);
  });

  test("refuses an unknown before, listing the built-in rules", async () => {
    for (const before of [`"no_such_rule"`, `"Filter_Pushdown"`, "3"]) {
      await rejectsWith(installExtension(oneRule("placed", "return { plan, changed: false };", `{ before: ${before} }`), "placed"),
        /registered a rule placed before .+, which is not a built-in rule: name one of filter_pushdown, file_pruning, join_reorder, projection_pushdown, topn \(in the order they run\)/);
    }
    assert.deepEqual(ruleNames(), BUILT_INS);
  });

  test("an install that throws after registering a rule leaves no rule registered", async () => {
    const source = `export default function install(kostka) {
  kostka.rules.register({ name: "half_done", doc: "", apply: (plan) => ({ plan, changed: false }) });
  throw new Error("changed my mind");
}`;
    await rejectsWith(installExtension(source, "half"), /^half: install failed at line 3: changed my mind$/);
    assert.deepEqual(ruleNames(), BUILT_INS);
  });
});

/** A scope whose stack has no extension lines. */
const scope = (name = "unit") => new ExtensionScope(name, () => null);
const rule = (name: string) => ({ name, doc: "d", apply: (plan: unknown) => ({ plan, changed: false }) });

describe("ExtensionScope's rules", () => {
  test("registerRule records the rule, and close removes it", () => {
    const s = scope();
    s.registerRule(rule("scope_rule"), undefined);
    s.registerRule(rule("scope_early"), { before: "topn" });
    assert.deepEqual(s.rules, ["scope_rule", "scope_early"]);
    assert.deepEqual(ruleNames(), [...BUILT_INS.slice(0, 4), "scope_early", "topn", "scope_rule"]);
    const added = allRules().find((r) => r.name === "scope_rule");
    assert.equal(added?.extension, "unit", "the registered rule names its extension");
    s.close();
    assert.deepEqual(s.rules, []);
    assert.deepEqual(ruleNames(), BUILT_INS);
  });

  test("a rule that is a class's instance keeps its this", async () => {
    const source = `class Mine {
  name = "classy";
  doc = "a class";
  apply(plan) {
    return this.unchanged(plan);
  }
  unchanged(plan) {
    return { plan, changed: false };
  }
}
export default function install(kostka) {
  kostka.rules.register(new Mine());
}`;
    const ext = await installExtension(source, "classy");
    try {
      assert.deepEqual(await rows(db, SQL), [[2], [3]]);
    } finally {
      ext.uninstall();
    }
  });

  test("refuses a rule with a bad field, or bad options, saying which", () => {
    const cases: [unknown, unknown, RegExp][] = [
      [null, undefined, /registered a rule that is not an object: null/],
      [{ ...rule("x"), doc: 3 }, undefined, /registered a rule x with no doc/],
      [{ ...rule("x"), apply: "no" }, undefined, /registered a rule x with no apply/],
      [rule("x"), "file_pruning", /registered a rule x whose options are not an object/],
      [rule("x"), null, /registered a rule x whose options are not an object/],
    ];
    for (const [r, options, re] of cases) {
      const s = scope();
      assert.throws(() => s.registerRule(r, options), (e) => e instanceof ExtensionError && re.test(e.message), String(re));
      s.close();
    }
    assert.deepEqual(ruleNames(), BUILT_INS);
  });

  test("refuses a rule once install returned, or once closed", () => {
    for (const end of [(s: ExtensionScope) => s.installed(), (s: ExtensionScope) => s.close()]) {
      const s = scope();
      end(s);
      assert.throws(() => s.registerRule(rule("late"), undefined), (e) => e instanceof ExtensionError && /registered a rule after install returned/.test(e.message));
      assert.deepEqual(ruleNames(), BUILT_INS);
    }
  });

  test("unregisterRule of a rule it did not register fails an assertion", () => {
    const s = scope();
    s.registerRule(rule("scope_own"), undefined);
    assert.throws(() => s.unregisterRule("topn"), /internal error: the scope of unit unregisters the rule 'topn', which it did not register/);
    s.unregisterRule("scope_own");
    assert.deepEqual(ruleNames(), BUILT_INS);
    assert.throws(() => s.unregisterRule("scope_own"), /internal error/, "nor twice");
    s.close();
  });
});
