---
id: 01-rules-api
status: in-progress
depends_on: []
origin: planned
---

# 01: Optimizer rules, expressions and plans in the extension API

## Goal

An extension can add optimizer rules, and read and build expressions and plan nodes:
`kostka.rules.register(rule, { before })`, `kostka.expr` and `kostka.plan`. Its rules
run when a query is compiled, on both engines, show in the workbench's rule list and
plan steps, and are removed on uninstall. A rule that breaks the contract is an
`ExtensionError` that names it. Serves G1.

## Context

- Spec: "Where it sits" (Rules), "Expressions and plans", "Rules from extensions",
  "Failures and limits", "Compatibility", "Workbench and docs".
- ADR 0013 (the extension API, the scope, the loader) and ADR 0014 (the Learn tab).
- Start from:
  - `src/sql/optimizer/rule.ts` (`Rule`, `optimize`, `MAX_ITERATIONS`, `rewritePlan`)
    and `rules.ts` (`DEFAULT_RULES`);
  - `src/api/query.ts` (`ALL_RULES`, the `rules` option);
  - `src/ui/session.ts` (`info().rules`) and `src/ui/app/query.tsx` (the rule list;
    which rules a new query tab selects);
  - `src/extend/api.ts` (`Kostka`, `API_DOCS`, `API_TYPES`, `createApi`) and
    `src/extend/extension.ts` (`ExtensionScope`: how it checks and wraps a function);
  - `src/core/expr.ts` (`ColumnRef`, `Literal`, `Call`, `Cast`, `isCall`,
    `conjuncts`), `src/core/functions/registry.ts` (`call`, `andAll`),
    `src/sql/plan.ts` (`Filter`, `Scan`, `Join`, `explain`).
- The rule registry lives in `sql/optimizer/rules.ts` (the domain module it extends);
  `extend/` only exposes it. The built-ins register in today's order.
- An extension's rule that hits `MAX_ITERATIONS` is an `ExtensionError`, a built-in's
  stays an internal error: `optimize` must be able to tell them apart (for example, a
  flag on the wrapped rule), without `extend/` reaching into `optimize`'s loop.
- `README.md`: the extension API section (rules, `kostka.expr`, `kostka.plan`) and
  the optimizer section (the registry).
- A new test file over 2 s alone goes into `SLOW_FILES` (`tools/test.ts`), and a new
  test file into a group of `TEST_GROUPS` (`tools/ci.ts`) if its folder isn't one.

## Acceptance criteria

1. With no extension installed, `allRules()` lists today's rules in today's order
   (`filter_pushdown`, `file_pruning`, `join_reorder`, `projection_pushdown`,
   `topn`), `ALL_RULES` is gone, and the golden fixture (`test/api/golden.test.ts`)
   is unchanged. Checked by: a test in `test/sql/`, and CI.
2. An extension's rule registered `before: "file_pruning"` runs after
   `filter_pushdown` and before `file_pruning` (the trace of `optimize` shows the
   order), on a query compiled for each engine; a rule with no `before` runs after
   every built-in; after uninstall, `allRules()` no longer lists it. Checked by: a
   test in `test/extend/`.
3. A rule that throws a plain `Error`, returns no `{ plan, changed }` with a plan
   node, returns a plan with another output schema, changes the plan it was given
   (`explain` before and after differ), or never stops reporting `changed`, gives an
   `ExtensionError` whose message names the rule (and, for a throw, the extension's
   line). A duplicate rule name, a name that is not lower case letters, digits and
   _, and an unknown `before` are refused with an `ExtensionError`; the one for an
   unknown `before` lists the built-in rules. Checked by: a test per case in
   `test/extend/`, each shown to fail with its check removed.
4. A `KostkaError` thrown by a rule passes through unchanged. Checked by: a test.
5. `kostka.expr` (`ColumnRef`, `Literal`, `Call`, `Cast`, `isCall`, `conjuncts`,
   `and`, `call`, `literal`) and `kostka.plan` (`Filter`, `Scan`, `Join`, `filter`,
   `rewritePlan`, `explain`) are on the frozen `kostka` object; `call` with arguments
   of the wrong types gives an `ExtensionError` naming the call. Each member has an
   `API_DOCS` entry, and `Expr`, `Rule` and the fields of `Filter` and `Scan` an
   extension reads have `API_TYPES` entries; the existing test that the members and
   the docs agree covers the new ones. Checked by: tests in `test/extend/`.
6. An extension's rule shows in the Session's `info().rules`, marked as an
   extension's; a new query tab selects it; its rewrites show in the plan steps under
   its name. Checked by: a test in `test/ui/session.test.ts`, and a browser check
   (a small extension installed through the Learn tab's "Try it", or the Session)
   recorded in the Log.
7. An extension whose `install` throws after registering a rule leaves no rule
   registered. Checked by: a test.
8. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
