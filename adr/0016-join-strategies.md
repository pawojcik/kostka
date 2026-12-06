# 0016: Join strategies on kostka's engine, and the nested loop's cost

- **Status:** Accepted (2026-12-06)
- **Project:** `work/intermediate-tutorials/spec.md`
- **Affects:** `src/engines/kostka/physical/join-strategy.ts`,
  `src/engines/kostka/physical/operators/indexed-probe.ts`,
  `src/engines/kostka/physical/operators/join.ts`,
  `src/engines/kostka/physical/planner.ts`, `src/engines/kostka/engine.ts`,
  `src/core/cost.ts`, `src/extend/extension.ts`, `src/extend/api.ts`,
  `src/extend/tutorials/range-join/`, `test/api/golden.test.ts`

## Context

A join with no equality in its condition (`t.time >= s.start AND t.time < s.stop`)
has no hash keys. kostka's planner broadcast its right side, and `HashProbeOp` put
every build row in one bucket and checked the condition on every pair. That is the
only way to run such a join without knowing more about its condition, and nothing
let outside code supply that knowledge. The cost model also charged nothing per pair
checked, so the nested loop looked as cheap as any index could be.

## Decision

kostka's engine gained **join strategies**: for a join with no equality keys, the
planner asks the registered strategies, and one that applies runs as
`IndexedProbeOp`, which uses the strategy's index to find each probe row's
candidates. An extension adds one with `kostka.joins.register(strategy)`. The
Spark-style engine has no such hook: it still runs these joins as a
`BroadcastNestedLoopJoin`. The first user is the tutorial "A range join".

The nested loop now pays for what it does: `HashProbeOp` charges the cost of the
residual condition for each pair it checks.

## Design

```mermaid
flowchart TD
  ext["install(kostka)"] --> api["extend/api.ts: kostka.joins.register"]
  api --> scope["extend/extension.ts: checks, wraps and records"]
  scope --> reg["engines/kostka/physical/join-strategy.ts: registerJoinStrategy"]
  pl["planner.ts: a join with no keys"] --> ch["chooseStrategy(JoinInfo)"]
  ch -->|a plan| op["IndexedProbeOp: build, probe, check"]
  ch -->|null| hp["HashProbeOp: every pair"]
```

- `join-strategy.ts`: `JoinInfo` (how, the whole condition, both sides' columns, the
  optimizer's row estimates, the workers), `JoinStrategy` (`plan`, `build`,
  `probe`), the registry, and `chooseStrategy`, which asks in registration order and
  copies the plan, frozen. A plan that is not JSON data is an `ExtensionError`.
  `extend/` reaches the registry through `engines/kostka/engine.ts`, the engine's
  public module; kostka's engine imports nothing from `extend/`.
- `IndexedProbeOp`: the build side is broadcast; the first split on a worker builds
  the index and keeps it in the worker's cache, as `HashProbeOp` keeps its hash
  table, holding memory as for a hash table of the same rows. Each candidate is
  checked as it comes: a whole number in `[0, n)`, given once, at most n per probe
  row; a break is an `ExtensionError` naming the strategy. The whole condition is
  evaluated on every candidate, so only a missed match can be wrong. A left join pads
  a probe row that matched nothing. Its state for the workbench is
  `{ index: { rows, bytes }, builds, probe_rows, candidates, matches, padded_rows }`
  (the index's counts sit in an object, since the workbench adds up numeric fields
  over splits).
- Cost: the nested loop's own costs (an insert per build row, a probe per probe row,
  an output row each), plus a sort of the build rows, a binary search per probe row
  (`searchCost` in `core/cost.ts`), and one evaluation of the condition per
  candidate. An index that gives every row costs a little more than the nested loop.
- The setting `indexedJoins` (default on) turns strategies off, so a run can be
  compared with the nested loop; the query tab shows it as "join strategies".
- The protocol is unchanged: the operator runs inside a split, and the coordinator
  sees no new command or event.

## Consequences

- With no strategy registered, every plan is as before. Simulated times changed for
  joins with a residual condition: the golden fixture's 6 entries of its one such
  query were recorded again (their steps, and their rows with the times masked, are
  the same).
- A strategy sees the probe value as a column of the probe side, not an expression:
  its plan is JSON, and the API has no evaluator an extension could run on a row.
- `join_reorder` may turn an inner join around and put the probe column on the build
  side, where the strategy no longer applies. The tutorial's checks that filter the
  probe side use left joins.
- A strategy that is slow, or a `probe` that loops without yielding, is not stopped
  in the engine's worker (as for functions, ADR 0013); a probe that yields forever
  stops at n candidates.

## Alternatives considered

- **Raw planner and operator hooks on both engines:** the reader would write an
  operator per engine and learn both protocols, about as hard as window functions.
  The strategy keeps the planning decision and the algorithm with the reader and the
  plumbing (broadcast, cache, condition, padding, cost) with the engine.
- **The Spark-style engine too:** left for later; it would need its own operator and
  a hook in its planner.
