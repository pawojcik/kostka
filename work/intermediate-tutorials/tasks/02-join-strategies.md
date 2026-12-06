---
id: 02-join-strategies
status: todo
depends_on: [01-rules-api]
origin: planned
---

# 02: Join strategies on kostka's engine

## Goal

An extension can add join strategies to kostka's engine with
`kostka.joins.register(strategy)`. A join with no equality keys asks them; one that
applies runs as `IndexedProbeOp`, which builds the strategy's index once per worker,
probes it, checks the whole condition on each candidate, pads left joins, and
charges the cost model for the build, the searches and the candidates. The
Spark-style engine is unchanged. Serves G2.

## Context

- Spec: "Where it sits" (Join strategies), "Join strategies (kostka's engine)"
  (`JoinInfo`, `JoinStrategy`, planning, execution, bounds, cost, protocol),
  "Failures and limits", "Compatibility".
- Depends on 01 for `kostka.expr` (a strategy reads the join's condition) and the
  scope's pattern of wrapping and recording what an extension registers.
- Start from:
  - `src/engines/kostka/physical/planner.ts` (`PlanBuilder.join`, `strategy`,
    `splitJoinCondition`), `operators/join.ts` (`HashProbeOp`: how it reads the
    broadcast buffer, uses `ctx.cache`, pads a left join, charges costs),
    `operator.ts`, `context.ts` (`cache`), `metrics.ts`;
  - `src/core/cost.ts` (`COST`);
  - `src/engines/spark/physical/planner.ts` (the `BroadcastNestedLoopJoin` it keeps);
  - `src/extend/api.ts`, `src/extend/extension.ts`.
- The registry and `JoinStrategy` live in `engines/kostka/physical/`; kostka's engine
  imports nothing from `extend/`, and `extend/` reaches the registry through the
  engine's public module, not its files. `test/architecture.test.ts` checks the
  layers: keep it passing, and add the new import rule to it if it has none that
  covers it.
- Check the spec's claim that the protocol is unchanged against
  `engines/kostka/protocol.ts` and the worker's cache before building on it; if it
  is false, change `tla/` in this task and run `npm run tla`.
- The workbench's operator view shows `IndexedProbe(<strategy>, inner|left)` with
  the plan and the counts (build rows, probe rows, candidates, matches), as
  `describe()` and `state()` give them.
- Tests mirror `src/`: `test/engines/kostka/` for the operator and the planner,
  `test/extend/` for the API. Use 2 workers of 2 cores, and compare with SQLite.
  Time a new test file alone; over 2 s, add it to `SLOW_FILES`.
- `README.md`: kostka's planner and operators (the strategy hook, `IndexedProbe`),
  and the extension API (`kostka.joins`).

## Acceptance criteria

1. A join with no equality keys, with a strategy registered whose `plan` applies,
   plans as `IndexedProbeOp` on kostka's engine and as `BroadcastNestedLoopJoin` on
   the Spark-style engine, with the same rows as SQLite on both, for an inner and a
   left join, with 2 workers of 2 cores. Checked by: a test in
   `test/engines/kostka/`.
2. A join with equality keys never asks a strategy (a strategy whose `plan` throws
   is never called), and with no strategy registered, every plan is as today.
   Checked by: tests.
3. Strategies are asked in the order they were registered, and the first that
   returns non-null is used. Checked by: a test with two strategies.
4. An out-of-range, repeated or non-integer candidate, more than n candidates for a
   row, a `plan` that is not JSON data, and anything but a `KostkaError` thrown by
   `plan`, `build` or `probe`, each give an `ExtensionError` that names the strategy.
   Checked by: a test per case, each shown to fail with its check removed.
5. The index is built once per worker and broadcast buffer, not once per split: with
   more splits than workers, `build` is called once per worker that probes. Checked
   by: a test that counts the calls.
6. Under `cpu: "model"`, a strategy whose probe returns every row costs at least as
   much simulated time as the nested loop, and one that returns only the matches
   costs less, on the same query and data. Checked by: a test in
   `test/engines/kostka/`.
7. A candidate that does not satisfy the condition never reaches the output, and a
   left join pads each probe row that has no matching candidate. Checked by: a test
   whose probe returns extra candidates.
8. `kostka.joins.register` refuses a duplicate name and a strategy without `plan`,
   `build` or `probe`; uninstalling removes the strategy; an install that throws
   leaves none registered. `kostka.joins.register`, `JoinStrategy` and `JoinInfo`
   have entries in `API_DOCS` and `API_TYPES`. Checked by: tests in `test/extend/`.
9. The workbench's operator view shows `IndexedProbe(<name>, inner)` with its plan
   and counts for a query that uses a strategy. Checked by: a browser check, in the
   Log.
10. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
    last commit (with `npm run tla`, if `tla/` changed).

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
