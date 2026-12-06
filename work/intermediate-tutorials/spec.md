# Intermediate tutorials: predicates that skip files, and a range join

- **Status:** Done (2026-12-06)
- **Affects:** `src/extend/` (`api.ts`, `extension.ts`, `tutorial.ts`, new
  tutorials under `tutorials/`), `src/sql/optimizer/rule.ts` and `rules.ts`,
  `src/api/query.ts`, `src/engines/kostka/physical/` (`planner.ts`, a new operator),
  `src/ui/` (`session.ts`, `app/learn.tsx`, `app/query.tsx`), `test/extend/`,
  `test/engines/kostka/`, `README.md`

## Context

The Learn tab has one tutorial, "Add a function: `timestamp_diff`" (ADRs 0013 and
0014). It is the easy end: one `register` call and a function of values. The other
end, window functions, is planned as its own project and touches the parser, the
analyzer, the plan, the rules and both engines. Nothing sits between them.

Two parts of kostka are good middle ground, because each can be extended through one
small hook, and the result is easy to see in the workbench:

- **Optimization.** File pruning (`sql/optimizer/file-pruning.ts`) skips a data
  file when its min/max statistics show no row can pass a filter, but it only
  understands `column op literal`, `IN`, `IS NULL` and boolean columns. A filter on
  `date_trunc('day', pickup_time)` or `name LIKE 'abc%'` reads every file. The NYC
  taxi table `trips` is written in pickup order as 13 files of 8,192 rows
  (`DEFAULT_FILE_ROWS`), so `date_trunc('day', pickup_time) = date '2024-01-15'`
  reads 13 files where 1 or 2 hold every row it keeps. The rules are a fixed list
  (`DEFAULT_RULES`, `ALL_RULES` in `api/query.ts`): nothing outside the source tree
  can add one.
- **Planning and execution.** A join with no equality in its condition (`t.time >=
  s.start AND t.time < s.stop`) has no hash keys. kostka's planner broadcasts the
  right side and its `HashProbeOp` compares every probe row with every build row:
  m × n evaluations of the condition. A sorted index on the build side would find
  each row's matches by binary search. The planner has a hook for new logical node
  kinds (`registerPlanner`), but none for choosing how a join runs.

This project adds two tutorials, one for each, and the hooks they need. The two
tutorials are **independent**: a reader can take either first, and neither assumes
what the other taught.

## Goals

1. **G1:** An extension can add **optimizer rules**:
   `kostka.rules.register(rule, { before })`, where `rule` is `{ name, doc,
   apply(plan) }` as `sql/optimizer/rule.ts` defines it, and `before` names the
   built-in rule it runs ahead of. Through `kostka.expr` and `kostka.plan` it can
   read and build expressions and plan nodes. An extension's rule runs when a query
   is compiled, on both engines; the workbench lists it with the built-in rules, and
   its rewrites show in the plan steps. Uninstalling the extension removes it.
2. **G2:** An extension can add **join strategies** to kostka's engine:
   `kostka.joins.register(strategy)`. For a join with no equality keys, the planner
   asks each strategy whether it applies; one that does gives a plan, and the
   engine's own operator then builds the strategy's index from the build side once
   per worker, asks it for each probe row's candidate matches, and checks the
   join's whole condition on each candidate. The cost model charges the index's
   build, the searches and the candidates, so a good index shows as less simulated
   time. The Spark-style engine is unchanged: it still runs such a join as a nested
   loop.
3. **G3:** A tutorial, "Skip files: predicates the statistics can use", in three
   steps. The reader writes a rule that adds, next to a filter the statistics can't
   use, a range on the column that they can, so file pruning skips files. It ends
   with `date_trunc(...) = ...`, `to_date(...) = ...` and `LIKE 'prefix%'` filters
   skipping files, the same rows as without the rule.
4. **G4:** A tutorial, "A range join", in three steps. The reader writes a join
   strategy for a condition that puts a column between two columns of the other
   side. It ends with such joins using a sorted index on kostka's engine, the same
   rows as the nested loop, in a fraction of its simulated time, and the nested loop
   kept where the estimates say the index doesn't pay.
5. **G5:** Each tutorial stands alone: it opens without any other tutorial passed,
   its checks and examples need nothing from another tutorial, and a step's example
   can query tables the tutorial brings, which "Try it in a query" creates when
   they are missing.

## Non-goals

- The Spark-style engine's join strategies. A strategy is used by kostka's engine
  only; on the Spark-style engine the same query runs as a
  `BroadcastNestedLoopJoin`, with the same rows.
- Hooks in the parser and the analyzer, new plan node kinds from extensions, and
  raw access to either engine's operators: the window functions project adds them.
- Several extensions installed in the engine's worker at once. As today, the
  workbench installs one; "Try it in a query" in one tutorial replaces the code of
  another.
- A strategy for joins that have equality keys: they keep the hash join.
- Protecting the engine from a rule or a strategy that is slow or never ends in the
  engine's worker (as for functions, ADR 0013). The checks run in the check worker,
  which the page stops.

## Design

### Where it sits

As in ADR 0013, `extend/` is an outer ring that only exposes hooks; each hook lives
in the domain module it extends:

- **Rules:** `sql/optimizer/rules.ts` keeps the rule list as a registry
  (`registerRule(rule, before)`, `unregisterRule(name)`, `allRules()`), with the
  built-ins registered in today's order. `api/query.ts` and the Session's `info`
  read `allRules()` instead of `ALL_RULES`.
- **Join strategies:** `engines/kostka/physical/` gains the `JoinStrategy` interface,
  a registry (`registerJoinStrategy`, `unregisterJoinStrategy`) and an operator,
  `IndexedProbeOp`, which the planner uses in place of `HashProbeOp` when a strategy
  applies. kostka's engine imports nothing from `extend/`. `extend/` reaches the
  registry through the engine's public module (`engines/kostka/engine.ts` or a new
  `index.ts`), not its files, and the shared layers still never import an engine:
  the extension API names kostka's engine because the hook is kostka's own.

```mermaid
flowchart TD
  ext["install(kostka)"] --> api["extend/api.ts: rules, joins, expr, plan"]
  api --> scope["extend/extension.ts: the scope wraps and records"]
  scope --> rr["sql/optimizer/rules.ts: registerRule"]
  scope --> jr["engines/kostka/physical: registerJoinStrategy"]
  rr --> q["api/query.ts: optimize(plan, allRules())"]
  jr --> pl["kostka planner: a join with no keys asks"]
  pl --> op["IndexedProbeOp: build, probe, check"]
```

### Expressions and plans (`kostka.expr`, `kostka.plan`)

Both tutorials read expressions; the first also builds them and plan nodes. The API
hands out the domain's own immutable classes, as it already does for
`ExecutionError`, so that `instanceof` works:

- `kostka.expr`: `ColumnRef`, `Literal`, `Call`, `Cast` (to recognize nodes),
  `isCall(e, name)`, `conjuncts(e)`, `and(...es)` (`andAll`), `call(name, args)`
  (binds a function by name, as the analyzer does; arguments of the wrong types are
  an `ExtensionError` naming the call), `literal(value, type)`.
- `kostka.plan`: `Filter`, `Scan`, `Join` (to recognize nodes), `filter(child,
  condition)` (a new Filter), `rewritePlan(plan, fn)` and `explain(plan)`.

Each member has an entry in `API_DOCS`, and the types they take (`Expr`, the node
classes' fields an extension reads, `Rule`, `JoinStrategy`, `JoinInfo`) have entries
in `API_TYPES`, so the Reference panel shows them.

Plan nodes and expressions are immutable by contract (`readonly`), not frozen: they
hold catalog objects (`Scan.info.meta`) that must not be frozen. Instead, the scope
checks that a rule left the plan it was given as it was (see below).

### Rules from extensions

`kostka.rules.register(rule, { before })` checks the rule's fields (`name` in the
same form as a function name, `doc` a string, `apply` a function), refuses a name
that is already a rule, and refuses a `before` that is not a built-in rule's name
(the error lists them). Without `before`, the rule runs after every built-in rule.
The rule then runs in `optimize` like a built-in one, to a fixpoint, at its place
in the list.

The scope wraps `apply`. The wrapper turns each way a rule can break the contract
in `rule.ts` into an `ExtensionError` that names the rule and, where there is one,
the extension's line:

- it throws anything but a `KostkaError`;
- it returns no `{ plan, changed }` with a plan node;
- the plan it returns has another output schema (ids, names, order) than the one it
  was given;
- it changed the plan it was given: `explain(plan)` before and after differ;
- it never reaches a fixpoint: `optimize` stops at `MAX_ITERATIONS`, and for an
  extension's rule that is an `ExtensionError` ("return changed: false when there
  is nothing left to do"), not an internal error.

The Session's `info` lists every rule with a flag for an extension's; a new query
tab selects every rule, so "Try it in a query" runs the reader's rule. The plan
steps show its rewrites under its name, as for a built-in rule.

### Join strategies (kostka's engine)

```ts
interface JoinInfo {
  readonly how: "inner" | "left";
  readonly condition: Expr;            // the whole join condition
  readonly left: readonly Field[];     // the probe side's columns, in row order
  readonly right: readonly Field[];    // the build side's columns, in row order
  readonly leftRows: number;           // the optimizer's estimates
  readonly rightRows: number;
  readonly workers: number;
}

interface JoinStrategy<Plan, Index> {
  readonly name: string;
  readonly doc: string;
  plan(join: JoinInfo): Plan | null;   // null: does not apply
  build(rows: readonly Row[], plan: Plan): Index;
  // the positions of the build rows that may match
  probe(index: Index, row: Row, plan: Plan): Iterable<number>;
}
```

- **Planning.** In `PlanBuilder.join`, a join whose condition has no equality keys
  (`splitJoinCondition` finds none) asks the registered strategies in the order
  they were registered; the first whose `plan` returns non-null is used. The plan
  must be JSON data (it is shown in the workbench and copied, frozen, into the
  operator); anything else is an `ExtensionError`. The build side is broadcast as
  today, and the operator is `IndexedProbeOp(strategy, plan, …)` in place of
  `HashProbeOp`. Joins with keys never ask.
- **Execution.** Each worker builds the index once per broadcast buffer, through
  the worker's cache (`ctx.cache`), as `HashProbeOp` builds its hash table, and holds
  memory for it as a hash table of the same rows does. For each probe row, it takes
  the candidates from `probe`, checks the whole join condition on each (so a
  candidate that does not match is harmless, and only a missed match is wrong), and
  for a left join pads a row that matched nothing.
- **Bounds and assertions.** A candidate must be a whole number in `[0, n)` for a
  build side of n rows, and a probe may give each position once: more than n
  candidates, an out-of-range position or a repeated one is an `ExtensionError`
  that names the strategy. So is anything but a `KostkaError` thrown by `plan`,
  `build` or `probe`.
- **Cost.** In the cost model, `build` is charged as a sort of n rows
  (`COST`'s per-row sort cost × n × log2(n)), each probe row as a search
  (log2(n) comparisons), and each candidate as one evaluation of the condition, as
  the nested loop charges every pair. So an index that returns every row costs a
  little more than the nested loop, and one that returns only the matches costs
  far less. The constants are those in `core/cost.ts`; the first task that adds the
  operator measures and states them.
- **The protocol is unchanged:** the operator runs inside a worker's split, like
  `HashProbeOp`, and the coordinator sees no new command or event. The first task
  checks this claim against `engines/kostka/protocol.ts`; if it is false, the change
  to `tla/` goes in the same task.

The workbench's operator view shows `IndexedProbe(<strategy>, inner|left)` with the
plan, the build rows, the probe rows, the candidates and the matches.

### The tutorials

Both are folders under `extend/tutorials/`, with the same parts as `timestamp-diff`
(`tutorial.ts`, a starter, one reference solution per step, `checks.ts`), and step 1
of each explains its API with a small example, as `timestamp_diff`'s step 1 does.
A `Tutorial` gains `exampleTables` (the same shape as its check tables), which "Try
it in a query" creates in the engine's Database, through the Session, when a table
of that name is missing.

**"Skip files: predicates the statistics can use"** (G3). The reader writes one
rule, `pruning_ranges`, registered before `file_pruning` (and so after
`filter_pushdown`, which moves filters down to the scan). For a Filter directly above
a Scan, it adds, for each conjunct it understands, an **implied range**: a
conjunction of comparisons on the plain column that holds for every row the conjunct
holds for. The conjunct itself stays, so the rows can't change; the range only lets
file pruning skip files.

1. **Dates.** `date_trunc(unit, c) = L` adds `c >= L AND c < L + 1 unit`, for the
   units `date_trunc` takes (year to second), and `to_date(c) = L` (c a timestamp)
   adds `c >= L AND c < L + 1 day`. The step teaches the Rule contract, the
   expression tree, and the fixpoint: a rule that adds the range again on its next
   pass never finishes, so the rule checks whether the range is there already.
   Example: a day of taxi trips, which reads 1 or 2 of the 13 files.
2. **Prefixes.** `c LIKE 'abc%'` adds `c >= 'abc' AND c < 'abd'`: the prefix is the
   pattern up to its first `%` or `_`, and the upper bound is the prefix with its
   last code point increased (a prefix that ends in U+10FFFF drops it and increases
   the one before; an empty prefix adds nothing). Strings compare by code point
   (`compareStrings`).
3. **The rest.** The other comparisons of `date_trunc(unit, c)` with a literal
   (`<`, `<=`, `>`, `>=`), a literal that is not the start of a unit (then `=` can
   hold for no row), a literal on the left, `NOT LIKE` and conjuncts inside `OR` left
   alone, and nulls. The checks run every query with and without the rule, on both
   engines, against SQLite.

**"A range join"** (G4). The reader writes one join strategy, `range_join`.

1. **Plan.** `plan` recognizes a condition with a conjunct `lo <= x` (or `<`, or
   flipped) and one `x <= hi` (or `<`), where x is an expression of the probe side
   and lo and hi are columns of the build side, and returns their positions and
   whether each bound is inclusive; `BETWEEN` arrives as such a pair. Other conjuncts
   may sit beside them: the operator checks the whole condition anyway. The starter
   gives a `build` and a `probe` that return every row, so the step's checks see the
   right rows and the strategy in the plan, and none of the speed.
2. **Index.** `build` sorts the build rows by lo and records the widest interval;
   `probe` finds by binary search the last row whose lo is at most x, and walks back
   while lo is at least x minus the widest width, giving the rows whose hi holds.
   Rows with a null bound never match. Intervals may overlap. The checks compare with
   SQLite (inner and left joins, overlapping intervals, nulls, inclusive and
   exclusive bounds) and compare the candidates and the simulated time with the
   nested loop's.
3. **Is it worth it?** With few probe rows, building and searching costs more than
   comparing every pair. `plan` uses `leftRows` and `rightRows` and the cost
   formula the step gives to keep the nested loop (return null) when the index
   would cost more. The checks plan joins with a filter on the probe side that
   leaves few rows, and with one that leaves many.

The example query of the range join joins `trips` with a tutorial table of the
15-minute slots of January 2024 (2,976 rows), on kostka's engine.

### Failures and limits

- Every way a rule or a strategy can break its contract is an `ExtensionError` with
  the extension's name and line (above). In the checks, a failed check says so; in a
  query, the query fails with that error.
- A rule that never reaches a fixpoint stops after `MAX_ITERATIONS` (100) passes. A
  probe gives at most n candidates per row.
- An extension that fails to install leaves no rule and no strategy registered
  (the scope closes on failure, as for functions).

### Compatibility

With no extension installed, every plan, result and simulated time is unchanged:
the rule registry holds today's rules in today's order, and a join with no keys and
no strategy plans as today. `ALL_RULES` goes, replaced by `allRules()`. Tutorials
saved in `localStorage` under other ids are untouched.

### Workbench and docs

- The Learn tab lists the two new tutorials. The query tab's rule list shows an
  extension's rules, marked as the extension's. The operator view shows
  `IndexedProbe`.
- `README.md`: the extension API (rules, join strategies, expressions, plans), the
  rule registry, the join strategy hook in kostka's planner, and the two tutorials.
- New ADRs at the end, as `run-project` writes them.

## Exit criteria

1. (G1) An extension's rule registered `before: "file_pruning"` runs after
   `filter_pushdown` and before `file_pruning` in `optimize`, on a query compiled for
   either engine, and is gone after uninstall. Checked by: a test in
   `test/extend/`.
   Tasks: 01.
2. (G1) Each contract break listed under "Rules from extensions" (a throw, no plan,
   a changed schema, a changed input plan, no fixpoint), and a duplicate name or an
   unknown `before`, gives an `ExtensionError` that names the rule. Checked by: a
   test per case in `test/extend/`.
   Tasks: 01.
3. (G1) With no extension installed, `allRules()` lists today's rules in today's
   order, and the golden fixture (`test/api/golden.test.ts`) is unchanged. Checked
   by: a test, and CI.
   Tasks: 01.
4. (G2) A join with no equality keys, with a strategy registered that applies,
   plans as `IndexedProbeOp` on kostka's engine and as a nested loop on the
   Spark-style engine, with the same rows as SQLite on both, for inner and left
   joins, with 2 workers of 2 cores. A join with keys plans as today. Checked by: a
   test in `test/engines/kostka/`.
   Tasks: 02.
5. (G2) An out-of-range, repeated or non-integer candidate, a plan that is not JSON
   data, and a throw from `plan`, `build` or `probe` each give an `ExtensionError`
   that names the strategy. Checked by: a test per case.
   Tasks: 02.
6. (G2) Under `cpu: "model"`, a strategy whose probe returns every row costs at
   least as much simulated time as the nested loop, and one that returns only the
   matches costs less, on the same query. The index is built once per worker and
   broadcast buffer, not per split. Checked by: a test in `test/engines/kostka/`.
   Tasks: 02.
7. (G3) Each step's reference solution of "Skip files" passes its checks and every
   earlier step's, and each step's starter fails one of them. Checked by:
   `test/extend/`.
   Tasks: 03.
8. (G3) With the reference solution, `date_trunc('day', pickup_time) =
   date '2024-01-15'` on the taxi trips reads at most 2 of their files, and without
   it all of them, with the same rows. Checked by: a test in `test/extend/`.
   Tasks: 03.
9. (G4) Each step's reference solution of "A range join" passes its checks and
   every earlier step's, and each step's starter fails one of them. Checked by:
   `test/extend/`.
   Tasks: 04.
10. (G4) With the reference solution, the example join of trips and slots gives the
    same rows as without it, in under a fifth of the nested loop's simulated time
    under `cpu: "model"`. Checked by: a test in `test/extend/` (on a sample of the
    trips small enough for the local tier, if the whole table is too slow; the
    test says which).
    Tasks: 04.
11. (G3, G4) Each check of each new tutorial fails on a copy of the reference
    solution broken the way the check is about. Checked by: `test/extend/`.
    Tasks: 03, 04.
12. (G5) Each new tutorial's checks pass on its reference solution with no other
    extension installed, and its examples run after "Try it in a query" in a
    workbench where only the taxi tables were loaded: the slots table is created.
    Checked by: a test of the Learn state, and a browser check.
    Tasks: 03, 04.
13. (G1, G2, G5) In the workbench, the Learn tab lists both tutorials; after "Try
    it in a query" in "Skip files", the query tab lists `pruning_ranges` among the
    rules and the plan steps show its rewrite; after "Try it" in "A range join", the
    operator view shows `IndexedProbe(range_join, inner)`. Checked by: a browser
    check, in the Log.
    Tasks: 01, 02, 03, 04.

## Alternatives considered

- **Raw planner and operator hooks for the range join, on both engines:** the
  reader would learn both engines' operator protocols and write two operators,
  about as hard as window functions. The strategy hook keeps the planning decision
  and the algorithm with the reader, and the plumbing (broadcast, cache, condition,
  left join padding, cost) with the engine.
- **The rule replaces the predicate instead of adding a range:** fewer comparisons
  per row, but every rewrite must then be exactly equivalent, nulls and all, and a
  mistake changes results. Adding an implied range can only skip files.
- **A predicate-pruning tutorial on a table of its own instead of the taxi trips:**
  the checks do use small tables of their own; the example uses the trips because
  they are already in the workbench, in pickup order, as 13 files.
- **Constant folding, predicate inference through joins, or limit pushdown as the
  optimizer tutorial:** each is a fine rule, but none shows its effect as plainly
  as files skipped.
- **Aggregates with mergeable state, or `LIMIT … OFFSET`, as the execution
  tutorial:** the first never makes the reader plan anything; the second needs
  parser and analyzer hooks, which the window functions project designs.
- **Two projects:** the tutorials are independent for the reader, but they share
  the expression API and the Learn tab's example tables; one project builds those
  once. Its tasks keep the tutorials apart, so either could be dropped alone.

## Unreachable goals

None.

## Changes during execution

- **02: the nested loop's cost.** The spec said kostka's nested loop charges every
  pair; `HashProbeOp` charged nothing per pair, so no index could cost less. It now
  charges the residual's cost for each pair it checks. Only the golden fixture's 6
  entries of the one query with a residual changed (their times; steps and rows
  with times masked are the same), against "every simulated time unchanged" in
  Compatibility. `IndexedProbeOp` also pays the nested loop's own per-row costs on
  top of the sort, a binary search per probe row (`searchCost`) and a condition
  check per candidate, so an index that returns every row costs more.
- **05 (ad hoc): the local tier under a minute.** After 03 merged, `npm test` took
  59-76 s in 3 runs (691 tests), over the minute AGENTS.md promises; 04 adds more
  tests. 05 runs after 04.
- **04: x is a probe-side column, not an expression.** A strategy's plan must be
  JSON, and the API has no evaluator an extension could run on a probe row.
- **04: a setting `indexedJoins` (default on)** turns join strategies off, so step
  2's checks can compare with the nested loop; the query tab shows it as a "join
  strategies" checkbox.
