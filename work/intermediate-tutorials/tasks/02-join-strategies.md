---
id: 02-join-strategies
status: approved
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

### Round 1: implementation (2026-12-06)

Commits: c22f74a..c7d5064 on `task/intermediate-tutorials/02-join-strategies`. CI
on c7d5064: https://github.com/pawojcik/kostka/actions/runs/47591507759 (passed).

**Assumptions checked.**

- The protocol is unchanged (true): `IndexedProbeOp` reads its build side through
  `wholeInputs()` (`per: "all"`), which the coordinator (`coordinator.ts` 312, 467,
  629), the worker's prefetch and `sim.ts` handle for any operator, and it uses
  `ctx.cache` as `HashProbeOp` does (`worker.ts` 565). No new command or event;
  `tla/` is untouched.
- **False:** the spec's "each candidate as one evaluation of the condition, as the
  nested loop charges every pair". kostka's `HashProbeOp` charged
  `probed × hashProbe + out × joinOutput` and nothing per candidate pair
  (`operators/join.ts`, `flush`), so a nested loop of m × n pairs cost about as
  much as m probes, and no index could ever cost less (criterion 6 could not hold).
  Only the Spark-style `BroadcastNestedLoopJoin` charged pairs. Fix: `HashProbeOp`
  now charges `exprCost(residual)` per candidate pair it evaluates the residual on.
  This changes the simulated time of joins with a residual, against the spec's
  "Compatibility" (every simulated time unchanged): in the golden fixture only the
  one query with a residual (`a.id < b.id`) changed, its 6 entries; its step counts
  are the same, and its steps and rows with the times masked are identical before
  and after (a masked digest run with the residual cost zeroed and not). Recorded
  again; `golden.test.ts`'s header says why.
- Also: with the spec's cost formula alone (sort + search + candidates), an index
  that gives every row costs *less* than the nested loop for small n (sortCost(4) =
  48 < 4 × hashInsert = 120, and log2(n) × sortCompare < hashProbe for n < 16). So
  the index pays the nested loop's own costs (an insert per build row, a probe per
  probe row, output rows) plus the sort (`sortCost`) and a search per probe row
  (new `searchCost(n)` = log2 n × sortCompare in `core/cost.ts`), and one condition
  evaluation per candidate. Then "every row" ≥ nested loop for every n, exactly by
  sort + searches. On the test's 200 × 40 join (cpu model) "only the matches" costs
  under half the nested loop's probe CPU (the test asserts `< loop / 2`).

**Design.** `engines/kostka/physical/join-strategy.ts`: `JoinInfo`, `JoinStrategy`,
the registry (`registerJoinStrategy`, `unregisterJoinStrategy`, `joinStrategies`),
`chooseStrategy` (asks in order, first non-null, frozen JSON copy via `jsonCopy`;
the depth bound `MAX_PLAN_DEPTH` = 64 catches cycles), `strategyName`.
`operators/indexed-probe.ts`: `IndexedProbeOp`. The planner (`indexedProbe`) asks
for an inner or left join with a condition and no keys. `engine.ts` re-exports the
registry: `extend/extension.ts` imports only that file (and `api.ts` its types);
`test/architecture.test.ts` has a new test for it, and the old "shared layers" test
allows exactly that file for `extend/`. The scope (`registerJoinStrategy`,
`#wrapStrategy`) checks fields, refuses duplicates, wraps plan/build/probe and the
iterator `probe` returns (each `next()` guarded, so a generator's throw is caught),
refuses a non-iterable or a non-number candidate, and passes frozen copies of the
JoinInfo (fields copied), the build rows and the probe row. The engine checks the
plan's JSON-ness (planner) and the candidates (operator: count > n first, then a
whole number in [0, n), then repeats with a stamp array), so a strategy registered
directly is checked too. `Extension` and the Session's `installExtension` answer
`joins` too. Departure: the operator's state is `{ index: { rows, bytes }, builds,
probe_rows, candidates, matches, padded_rows }` (the workbench sums numbers over
splits, so the build side's rows sit in an object, taken from the first split).

**Criteria.**

1. `test/engines/kostka/join-strategies.test.ts`, "inner: IndexedProbe on kostka,
   BroadcastNestedLoopJoin on the Spark-style engine, the same rows as SQLite on
   both" and "left: …" (2 nodes × 2 cores, 10 probe files, > 50 rows).
2. Same file, "a join with keys, or a cross join, never asks: the plan is the one
   with none registered" (a strategy whose plan throws; it does throw on the no-keys
   join), and "with none registered, a join with no keys is a nested loop"; the
   golden fixture (no strategies) is unchanged but for the residual cost above.
3. Same file, "in the order they were registered: the first non-null plan is used";
   `test/engines/kostka/physical/join-strategy.test.ts`, the chooseStrategy tests.
4. Operator: `test/engines/kostka/physical/indexed-probe.test.ts`, "refuses a
   candidate that breaks the contract" (out of range n and -1, 0.5, "0", repeated,
   more than n, never ending); through queries in `join-strategies.test.ts` (plan
   not JSON, out of range, 1.5, twice, more than n); `jsonCopy` cases in
   `join-strategy.test.ts`; throws from plan/build/probe (and a generator's body),
   a KostkaError passing through, and non-iterables in `test/extend/joins.test.ts`.
   Mutation runs (31 mutations, each restored): removing each check makes a test
   fail, except `typeof c !== "number"` in the operator, which only narrows the
   type for TypeScript (`Number.isInteger` rejects a non-number on its own).
5. `join-strategies.test.ts`, "the index is built once per worker that probes":
   builds = 2 = the workers that ran the probe pipeline's splits, splits > workers;
   unit test "builds the index once: a second split on the worker reuses it".
6. `join-strategies.test.ts`, "under the cost model: …" (op CPU and elapsed time);
   exact costs in the unit test "charges the inserts and the sort …".
7. `join-strategies.test.ts`, "left: a probe row with no match among extra
   candidates is padded" (candidates > matches, padded > 0, rows = SQLite, inner
   too); unit tests "a candidate that does not satisfy the condition never reaches
   the output", "a left join pads …".
8. `test/extend/joins.test.ts`: duplicate name, missing plan/build/probe and bad
   fields, uninstall removes, an install that throws leaves none, the reference
   documents `joins.register`, `JoinStrategy`, `JoinInfo`; `api.test.ts` checks the
   docs match the members and `joins` is frozen.
9. Browser (headless Chromium over CDP, built `docs/`): saved a tutorial state
   holding an extension with an `every_row` strategy, reloaded (the page installs
   it), loaded the users/orders sample, ran
   `select u.id, o.id from users u join orders o on o.amount > u.id * 3` on kostka.
   The Program view shows `P1.1 IndexedProbe(every_row, inner)`, 2,000 → 308,977
   rows; its panel shows the help text, strategy, doc, how, plan (`all: true`),
   build `B0 (broadcast)`, condition, index rows 20000 and bytes 800000, builds 1,
   probe_rows 2000, candidates 40000000, matches 308977, and the note "built the
   index of every_row: 20,000 rows, 800,000 bytes".
10. Type check passes; `npm run test:changed -- main` 465 passed; `npm run build`
    succeeds; lint:prose passes; CI passed on c7d5064 (`tla/` unchanged).

The new test files timed alone (3 runs, on the Pi): join-strategies 5.9-6.9 s, joins
4.7-4.8 s (rules.test, listed at 2.5, took 4.3 s the same way), so both are in
`SLOW_FILES`, at 3.6 and 2.9.

**Gotchas.**

- The golden fixture holds digests only, so "only the times changed" needs a masked
  digest computed with the old and the new code, and there is no recorder: both
  were small scripts in the worktree's `.cache/`.
- The workbench sums numeric state fields over splits: a per-split count like the
  build side's rows must go in an object, or it shows multiplied.
- The worktree guard refuses `git add -u` in a command with anything else, and
  heredocs with `${`: edit scripts went into `.cache/*.py`. The Edit tool is refused
  on the main checkout's task file.
- The users/orders sample has no `age` column (users: id, name, city, active).

### Round 1: review of c22f74a..c7d5064 (2026-12-06)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47591507759 on c7d5064:
passed. Here, in the worktree: the type check passes, `npm run build` succeeds,
`npm run lint:prose -- main` passes, `npm run test:changed -- main` 680 of 680
passed. Mutations I ran myself (each reverted): removing the repeat check in
`IndexedProbeOp` fails "repeated"; zeroing `HashProbeOp`'s residual cost fails "under
the cost model: …".

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | IndexedProbe on kostka, BNLJ on Spark, same rows as SQLite, inner and left, 2 × 2 | Met, tested | `test/engines/kostka/join-strategies.test.ts`: "inner: IndexedProbe on kostka, …" and "left: …" (> 50 rows, labels on both engines, the JoinInfo it was asked with) |
| 2 | keys never ask; none registered: plans as today | Met, tested | same file: "a join with keys, or a cross join, never asks …" (a throwing plan, shown to be asked on the no-keys join), "with none registered, a join with no keys is a nested loop"; the golden fixture (only the residual-cost change, see the spec's Changes) |
| 3 | asked in order, first non-null wins | Met, tested | same file: "in the order they were registered …" (two orders); `physical/join-strategy.test.ts`: chooseStrategy tests |
| 4 | each contract break is an ExtensionError naming the strategy | Met, tested | `physical/indexed-probe.test.ts`: "refuses a candidate …" (7 cases); `join-strategies.test.ts`: 5 cases through queries; `join-strategy.test.ts`: `jsonCopy` cases; `test/extend/joins.test.ts`: plan/build/probe throws (and a generator), KostkaError passes, non-iterables. Repeat-check mutation confirmed by me |
| 5 | build once per worker, splits > workers | Met, tested | `join-strategies.test.ts`: "the index is built once per worker that probes …" (asserts splits > workers = 2, builds = 2); unit "builds the index once …" |
| 6 | cost model: every row ≥ nested loop; matches < nested loop | Met, tested | `join-strategies.test.ts`: "under the cost model: …" (op CPU and elapsed); exact costs in the unit test "charges the inserts and the sort …" |
| 7 | non-matching candidates dropped; left join pads | Met, tested | `join-strategies.test.ts`: "left: a probe row with no match among extra candidates is padded"; unit tests "a candidate that does not satisfy …", "a left join pads …" |
| 8 | register refuses duplicates and missing methods; uninstall; failed install; docs | Met, tested | `test/extend/joins.test.ts` (each case), `test/extend/api.test.ts` (docs match members, `joins` frozen) |
| 9 | workbench shows `IndexedProbe(<name>, inner)` with plan and counts | Met, not tested | the implementor's CDP check in the Log (label, plan, counts, note). I did not repeat it: the program view renders `label()`, `describe()` and `state()` generically, and all three are unit-tested ("label, describe and what it reads", the state assertions); a browser test isn't part of the suite |
| 10 | checks and CI | Met | above |

The changed claim (the nested loop now charges the residual per pair, so the golden
fixture's 6 entries of one query changed) holds: `HashProbeOp` on `main` charged
nothing per pair, so criterion 6 could not hold without it, and it is recorded in the
spec's "Changes during execution" and in `golden.test.ts`'s header.

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `JoinInfo`, `JoinStrategy`, the registry, `chooseStrategy`, `jsonCopy` (`physical/join-strategy.ts`) | added | ✓ | ✓ (rules in the header, assertions for misuse, ExtensionError for a bad plan) | ✓ `join-strategy.test.ts` |
| `IndexedProbeOp` | added | ✓ | ✓ (candidate checks, broadcast-only assertion) | ✓ `indexed-probe.test.ts` (fake context, no simulation) |
| `HashProbeOp` residual cost | changed | ✓ header updated | ✓ | only through a query: finding 2 |
| `searchCost` (`core/cost.ts`) | added | ✓ | ✓ | no test of its own: finding 2 |
| `ExtensionScope.registerJoinStrategy` / `unregisterJoinStrategy` / `joins`, `Extension.joins` | added | ✓ header updated | ✓ | ✓ `test/extend/joins.test.ts` |

Layers: `extend/` imports only `engines/kostka/engine.ts`, and
`test/architecture.test.ts` checks it; no engine imports `extend/`. The protocol is
unchanged (no new command or event; `tableBuilt` is the existing worker hook), so
`tla/` is rightly untouched. The Spark-style engine has no change.

#### Findings

1. **Should fix**: `src/extend/api.ts:2-7` and `README.md:1764-1775`
   - **What:** two edited paragraphs are left with a short line in the middle: "units),
     gathered in one place, and" in the header comment of `api.ts`, and "all of this).
     Nothing sandboxes an" in the README's onion paragraph.
   - **Why:** LEARNINGS, "Edited paragraphs are left wrapped badly" (lint:prose
     catches only long lines).
   - **Do:** rewrap both paragraphs to the file's width.
2. **Should fix**: `src/core/cost.ts:44`, `test/engines/kostka/physical/indexed-probe.test.ts`
   - **What:** `searchCost` has no test of its branches: the only use in a test
     computes the expected value with `searchCost` itself, at n = 4, so the `n > 1 ? …
     : 0` branch and the formula are never checked.
   - **Why:** AGENTS.md, "Each new public function … has a unit test of its branches".
   - **Do:** add a small test (in `indexed-probe.test.ts` or a new
     `test/core/cost.test.ts`, which then goes in a group of `TEST_GROUPS`) asserting
     `searchCost(0) === 0`, `searchCost(1) === 0` and
     `searchCost(8) === 3 * COST.sortCompare`.
3. **Note**: `src/engines/kostka/physical/planner.ts:241`
   - **What:** the runtime row filter is added only when a `HashProbeOp` runs earlier
     in the pipeline; an earlier `IndexedProbeOp` (which does as much work per row or
     more) does not count. The comment now says "hash probe", so it is accurate.
   - **Do:** nothing needed now; worth a thought if the range join tutorial chains a
     range join before a hash join.
4. **Note**: `src/engines/kostka/physical/operators/indexed-probe.ts:97-109`
   - **What:** the index's memory is grown once, after every piece is fetched, where
     `HashProbeOp` grows it piece by piece. The amount ends the same; only when a
     memory limit is hit differs.
   - **Do:** optional: grow after each piece, as `HashProbeOp` does.
5. **Note**: `test/api/sql-vs-sqlite.test.ts`
   - **What:** AGENTS.md asks a change to execution to add its configuration there;
     a registered strategy is not a setting, and `join-strategies.test.ts` already
     compares both engines with SQLite (and has the recovery test), so I don't ask for
     it.

### Round 2: answers to review 1

Commit: 1f6f8f5 (CI: https://github.com/pawojcik/kostka/actions/runs/47593195969).

1. **Should fix, done.** `src/extend/api.ts`: rewrapped the header comment's first
   paragraph. `README.md`: rewrapped the onion paragraph ("Nothing sandboxes an
   extension: …"). I checked every other comment line the diff adds or changes
   that is under 55 columns: each one ends a paragraph, so none is left short in
   the middle.
2. **Should fix, done.** `test/engines/kostka/physical/indexed-probe.test.ts`,
   "searchCost: log2 n comparisons, none for 0 or 1 rows": `searchCost(0)` and
   `searchCost(1)` are 0, `searchCost(8)` is 3 × sortCompare, `searchCost(2)` is
   sortCompare. Mutations, each restored: `n >= 0` (searchCost(0) is -Infinity)
   fails it, and so does dropping `× COST.sortCompare`. (`n > 0` gives the same
   values, since log2 1 = 0.) The file's header names it.
3. **Note, unchanged.** The row filter still counts only an earlier hash probe;
   the comment says so.
4. **Note, unchanged.** The index's memory is still grown once, after every piece
   is fetched: the amount at the end is the same, and growing after each piece would
   compute the row size again on every piece.
5. **Note, nothing to do.**

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-06 01:39 | 41 | 295k |
| 1 | review | 2026-12-06 02:20 | 4 | 128k |
| 2 | implement | 2026-12-06 02:25 | 8 | 309k (cumulative) |
