# 0015: Optimizer rules from extensions, and expressions and plans in the API

- **Status:** Accepted (2026-12-06)
- **Project:** `work/intermediate-tutorials/spec.md`
- **Affects:** `src/sql/optimizer/rule.ts`, `src/sql/optimizer/rules.ts`,
  `src/api/query.ts`, `src/extend/api.ts`, `src/extend/extension.ts`,
  `src/ui/session.ts`, `src/ui/app/query.tsx`,
  `src/extend/tutorials/pruning-ranges/`

## Context

The optimizer's rules were a fixed list (`DEFAULT_RULES`, exported again as
`ALL_RULES` by `api/query.ts`). Nothing outside the source tree could add a rule,
and the extension API (ADR 0013) gave extensions only functions: they could not read
or build an expression or a plan node. So no tutorial could teach optimization.

## Decision

The rule list became a **registry** in the optimizer's own module. An extension adds
a rule through `kostka.rules.register(rule, { before })`, and reads and builds
expressions and plan nodes through `kostka.expr` and `kostka.plan`. As for functions,
`extend/` only exposes the hook; the registry lives in the domain module it extends.
The first user is the tutorial "Skip files: predicates the statistics can use".

## Design

```mermaid
flowchart TD
  ext["install(kostka)"] --> api["extend/api.ts: rules, expr, plan"]
  api --> scope["extend/extension.ts: checks, wraps and records the rule"]
  scope --> reg["sql/optimizer/rules.ts: registerRule(rule, before)"]
  reg --> q["api/query.ts: optimize(plan, allRules())"]
```

- `sql/optimizer/rules.ts`: `BUILT_IN_RULES` (filter pushdown, file pruning, join
  reorder, projection pushdown, top-n, in that order), `allRules()`,
  `registerRule(rule, before)`, `unregisterRule(name)` and `isBuiltInRule(name)`. A
  rule with no `before` runs after every built-in. `ALL_RULES` is gone; the Session's
  `info().rules` and the query compiler read `allRules()`.
- `Rule` has an optional `extension` field: the name of the extension that added it.
  `optimize` uses it to report a rule that never reaches a fixpoint (100 passes) as
  an `ExtensionError` naming the rule, where for a built-in it stays an internal
  error. The Session marks such a rule in `info().rules`, and the query tab shows it
  as "from your extension <name>"; a new query tab selects every rule.
- The scope checks a rule's fields and refuses a duplicate name or an unknown
  `before` (the error lists the built-ins). It wraps `apply`: a throw that is not a
  `KostkaError`, a result with no plan node, a plan with other output columns, and
  a change to the plan it was given (its `explain` before and after differ) are each
  an `ExtensionError` naming the rule.
- `kostka.expr` gives the expression classes (`ColumnRef`, `Literal`, `Call`,
  `Cast`), `isCall`, `conjuncts`, and builders that check what they are given
  (`and`, `call`, which binds a function as the analyzer does, `literal`).
  `kostka.plan` gives `Filter`, `Scan`, `Join`, `filter`, `rewritePlan` and
  `explain`. These are kostka's own immutable classes, not frozen copies: plan nodes
  hold catalog objects that must not be frozen, so the wrapper's `explain` check
  stands in for freezing.
- `fitsType` and `isDataType` moved to `core/types.ts`, shared by the scope's checks
  of functions and of expressions.

## Consequences

- An extension can add a rule that runs on both engines (the plan is logical), shows
  in the workbench's rule list and plan steps, and is removed on uninstall.
- The page's bundle now holds the plan and expression classes, because the API's
  docs live in `api.ts`, which imports them. A few KB.
- `rewritePlan` visits the children of the node its function returns, so a rule that
  puts a node above the one it was given recurses until the stack overflows; it must
  match the parent instead, as the tutorial's rule does (it rewrites the Filter above
  a Scan). Neither `plan.rewritePlan`'s doc nor the tutorial warns of it yet.
- File pruning reads only `column op literal` with the literal in the column's own
  type, so a rule that writes predicates for it must write them that way.

## Alternatives considered

- **Freezing the plan before a rule sees it:** it would freeze catalog objects the
  plan shares with the catalog.
- **A rule that replaces a predicate instead of adding an implied range** (for the
  tutorial): fewer comparisons per row, but any mistake changes results; an added
  range can only skip files.
