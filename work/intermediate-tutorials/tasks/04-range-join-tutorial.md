---
id: 04-range-join-tutorial
status: approved
depends_on: [02-join-strategies]
origin: planned
---

# 04: The tutorial "A range join", and tables a tutorial brings

## Goal

The Learn tab has the tutorial "A range join", in three steps, in which the reader
writes the join strategy `range_join`. It ends with range joins using a sorted index
on kostka's engine, the same rows as the nested loop, in a fraction of its simulated
time, and the nested loop kept where the estimates say the index doesn't pay. A
tutorial can bring example tables, which "Try it in a query" creates. Serves G4 and
G5.

## Context

- Spec: "The tutorials" (`exampleTables`, the second tutorial, its three steps, its
  example), "Workbench and docs".
- The existing tutorial `src/extend/tutorials/timestamp-diff/` and its tests are the
  model (see task 03's Context for what they check; this task doesn't depend on 03,
  and "Skip files" may not exist yet).
- `exampleTables` on `Tutorial` (`src/extend/tutorial.ts`) has the shape of
  `CheckTable`. "Try it in a query" (`tryIt` in `src/ui/app/learn.tsx`) creates each
  missing one in the engine's Database through the Session (an existing Session
  method, such as `createTable` and a write of rows, if one fits; else a new one,
  tested in `test/ui/session.test.ts`). The example opens on kostka's engine.
- The example table: the 15-minute slots of January 2024 (2,976 rows: a start, a
  stop and a label), joined with `trips` on `pickup_time >= start AND pickup_time <
  stop`, or names `start`/`stop` replaced if they are keywords.
- Step 3's cost formula uses the constants task 02 states for `IndexedProbeOp`
  (`core/cost.ts`); the instructions give it so the reader can compute it.
- A join of the whole trips table with the slots in a test may be slow on the Pi:
  measure, and use a sample of the trips in the local tier if needed (say which in
  the test).
- `README.md`: the tutorials' list, and `exampleTables`.

## Acceptance criteria

1. Each step's reference solution passes its own checks and every earlier step's,
   and each step's starter fails at least one of the step's checks. Checked by:
   `test/extend/`.
2. Each check fails on a copy of the reference solution broken the way the check is
   about (for example: an exclusive bound treated as inclusive, no walk back over
   overlapping intervals, rows with a null bound kept, the index used when the
   probe side is tiny), and that copy loads and passes every other check of its
   step. Checked by: `test/extend/`, all copies in the full tier.
3. The checks compare rows with SQLite for inner and left joins, overlapping
   intervals, null bounds, and inclusive and exclusive bounds, and step 2's checks
   compare the candidates and the simulated time with the nested loop's. Checked
   by: reading `checks.ts`, and criterion 2.
4. With the reference solution, the example join of trips and slots gives the same
   rows as without it, in under a fifth of the nested loop's simulated time under
   `cpu: "model"`. Checked by: a test in `test/extend/` (on a sample of the trips in
   the local tier if the whole table is slow; the test says which).
5. "Try it in a query" creates a tutorial's example tables when they are missing,
   and leaves an existing table of that name as it is. Checked by: a test of the
   Learn tab's logic or the Session, with each branch.
6. The tutorial's checks pass on its reference solution with no other extension
   installed, it opens with no other tutorial passed, and its examples run after
   "Try it" in a workbench where only the taxi tables were loaded. Checked by: a
   test, and a browser check in the Log.
7. In the workbench, after "Try it", the operator view of the example query shows
   `IndexedProbe(range_join, inner)`. Checked by: a browser check in the Log.
8. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

### Round 1: implementation (2026-12-06)

Commits on `worktree-agent-a0e472fa77f6b0996`, pushed to
`task/intermediate-tutorials/04-range-join-tutorial`: c23d63c (the tutorial, example
tables, the setting `indexedJoins`), cc97fe6 (pruning_ranges's test allows a third
tutorial), f6db0a9 (two comments). CI on f6db0a9: https://github.com/pawojcik/kostka/actions/runs/47601685215 passed.

**Assumptions checked.**

- The plan must be JSON data (`jsonCopy`) and the API has no evaluator, so x is a
  *column* of the probe side, not "an expression of the probe side" as the spec says:
  `probe` can only read a value at a position. Departure from the spec's wording;
  the instructions and README say "a column".
- The step 2 checks must compare with the nested loop, but a check can't uninstall
  the reader's strategy. Added a kostka setting, `indexedJoins` (default on; off: no
  join asks the strategies), in `kostkaSettings`, `PlannerSettings`,
  `PlanBuilder.indexedProbe`, the query tab's physical planner (a "join strategies"
  checkbox, and the summary line) and README. Step 2's instructions point to it, so
  the reader can compare in the workbench too. Not in the spec's design.
- `join_reorder` makes the smaller side of an inner join the build side, so a range
  join whose probe side is filtered small comes out the other way round (x on the
  build side) and the strategy does not apply. The checks that filter events (step 3,
  `bunched`) use left joins, which keep their sides; step 1's example is a left join
  for the same reason (in a made-up sample the 3-hour filter flipped the inner join).
- The cost model's constants (`core/cost.ts`): `exprNode` 3, `sortCompare` 6;
  `IndexedProbeOp` charges `sortCost(n)` per build, `searchCost(n)` per probe row and
  `exprCost(condition)` per candidate, and the nested loop `exprCost` per pair (both
  pay the same hash insert, probe and output costs). Step 3's formula uses exactly
  these: `index = workers × n × 6 log2 n + m × (6 log2 n + 3 × nodes)`,
  `nested loop = m × n × 3 × nodes`.
- Measured: the example join on one day of the NYC taxi trips takes 14 s of wall time
  as a nested loop on the Pi (12.3 ms simulated with the index, 1,093 ms as the nested
  loop); the whole month would take minutes. So criterion 4's test uses a day of the
  real trips in the full tier, and 100 made-up trips in the local tier (with
  `io: "none"`, since in so small a sample the reads of the two tables hide the
  join's time); the test names say which.

**Criteria.**

1. `test/extend/range-join.test.ts`, "each step": every step's starter fails one of
   its own checks and passes the earlier steps'; every step's reference solution
   passes all checks up to it with no other strategy registered (full tier; run here
   with `KOSTKA_TESTS=full`: 20 of 20 passed for these and the copies).
2. Same file, "each check fails on a solution broken the way it is about": 10 copies,
   one per check (a test asserts it), each loading and failing its check, with every
   other check *of its step* passing. Earlier steps' checks are not asserted: a copy
   is of the final solution, and step 1's checks compare rows, which a step 2 copy
   with a broken index gets wrong (the pruning_ranges test asserts every check; the
   criterion says "of its step"). The copies: no turning around; only < and >; only
   two conjuncts; a plan with one bound; no walk back; an inclusive hi taken as
   exclusive; rows with a null bound kept; no test of hi; no cost check; 7 nodes
   always. Local tier: the no-walk-back copy.
3. `checks.ts`: SQLite rows for inner and left joins (OVERLAPS, OTHER_CONJUNCTS),
   overlapping intervals and null bounds (`bands`), inclusive and exclusive bounds
   (`spans` and BOUNDS, with times on both bounds; a test asserts each way of writing
   the bounds keeps other rows). Step 2's "few candidates" check compares the
   candidates with the pairs that match (SQLite's count; the instructions' index
   gives exactly those, which a test asserts) and the simulated time with the nested
   loop's (`indexedJoins` off, `cpu: "model"`, `io: "none"`): under half. The null
   bounds check counts candidates on `bunched`, whose intervals all hold every time
   it probes, so only a null row can be one too many (asserted in "the checks' tables
   reach their cases").
4. "on a sample of 100 trips …" (local) and "on a day of the NYC taxi trips …" (full):
   the same rows as without the extension (the nested loop), in under a fifth of its
   simulated time.
5. `test/ui/session.test.ts`, "createMissingTables creates a tutorial's tables that
   are missing …": it creates the missing one in its files, leaves an existing table
   (other columns, its rows, its version) as it is, and creates nothing on a second
   call. `createTable` (shared with `loadTables`) has its own test in
   `test/extend/checks.test.ts` (fileRows restored after a success and a failure).
6. "the reference solution of the step passes … with no other extension installed";
   "the tutorial opens on the Learn tab at step 1 with no other tutorial passed";
   "each step's example runs after Try it … with only the taxi tables loaded" (a
   Session with only trips and zones; `createMissingTables` creates `slots`; each
   step's example runs with that step's solution, using range_join; full tier on the
   NYC taxi trips, local on 6,000 made-up trips). Browser (headless Chromium, fresh
   profile, no tables): the state set to the reference solution with steps 1 and 2
   passed; Run checks in the browser: "10 of 10 checks passed"; Try it loaded the
   taxi tables and created `slots` (the Tables tab lists trips, zones, slots); step
   3's example ran, 10 result rows; Try it on step 1: its example ran, 12 rows.
7. Browser: the Program view of step 3's example (an inner join) shows
   `IndexedProbe(range_join, inner)`; step 1's (a left join) shows
   `IndexedProbe(range_join, left)`; with "join strategies" cleared, the summary says
   "no join strategies" and the Program view shows `HashProbe(left, 0 key(s))`.
8. Type check clean, `npm run build` ok, `npm run test:changed -- main` passed but
   the pruning_ranges listing test (fixed in cc97fe6), `npm run lint:prose -- main`
   clean; CI: https://github.com/pawojcik/kostka/actions/runs/47601685215 passed.

**Gotchas.**

- A broken copy of a tutorial's *final* solution runs the earlier steps' checks with
  the final code, so a copy that breaks the index also fails step 1's row checks:
  assert "every other check of its step", not of every step.
- `join_reorder` turns a filtered inner range join around (x lands on the build
  side): checks and examples that filter the probe side use left joins, or the
  strategy silently does not apply.
- A bound on candidates that ignores hi is too loose to catch kept null rows (the hi
  test removes more than the null rows add); "candidates ≤ pairs that match" is tight
  for the instructions' index, and the null-bounds table is built so that only null
  rows can exceed it.
- Under the default cloud IO, a small join's simulated time is mostly the reads'
  latency (25.6 vs 26.9 ms): compare join times with `io: "none"`.
- The new test file takes about 16 s in the local tier (two runChecks of 3-4 s each);
  added to `SLOW_FILES`. Task 05 rebalances the local tier.
- The worktree guard refused a Python script that ran git through `subprocess`, and
  the Edit tool refused the task file in the main checkout (this entry is the
  fallback file).

### Round 1: review of c23d63c..f6db0a9 (2026-12-06)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47601685215 on f6db0a9:
passed

Run here in the worktree: the type check is clean, `npm run build` succeeds,
`npm run test:changed -- main` passed (706 of 706, local tier), and
`npm run lint:prose -- main` is clean.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | solutions pass, starters fail | Met, tested | `test/extend/range-join.test.ts`: "each step" (every step's starter and solution in the full tier; the solutions with no strategy registered before and after) |
| 2 | one broken copy per check, which passes the rest of its step | Met, tested | same file: "each check fails on a solution broken the way it is about …" (10 copies, "there is one broken copy per check" asserts one per check; 5 assert the message) |
| 3 | rows vs SQLite for each case; candidates and time vs the nested loop | Met, tested | read `range-join/checks.ts`: OVERLAPS (inner and left, overlapping bands with null bounds), OTHER_CONJUNCTS (left), BOUNDS (both bounds hit, a test shows each wording keeps other rows), `faster` (candidates ≤ SQLite's matches, time under half of `indexedJoins: false`); "the checks' tables reach their cases" |
| 4 | example join: same rows, under a fifth of the time | Met, tested | "on a sample of 100 trips …" (local, `io: "none"`) and "on a day of the NYC taxi trips …" (full); both assert the operators on both runs |
| 5 | Try it creates missing example tables, keeps existing ones | Met, tested | `test/ui/session.test.ts`: "createMissingTables creates a tutorial's tables that are missing …" (missing, existing with other columns, second call); `test/extend/checks.test.ts`: "createTable …" |
| 6 | standalone: no other extension, opens alone, examples after Try it | Met, tested | range-join.test.ts: the reference solution tests assert no strategy registered; "the tutorial opens on the Learn tab at step 1 …"; "each step's example runs after Try it …" (only trips and zones, then `slots` created, each example uses range_join); the browser output in the worktree's `.cache/browser.out` matches the Log |
| 7 | operator view shows `IndexedProbe(range_join, inner)` | Met, not tested | the implementor's headless run (`.cache/browser.out`: "step 3: operators shown: IndexedProbe(range_join, inner)"); the logic behind it is tested by criterion 6's test, which reads `explain()` |
| 8 | type check, tests, build, CI | Met | above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Tutorial.exampleTables` | added | ✓ (doc comment) | ✓ shape of `CheckTable` | ✓ (range-join listing test, session test) |
| `createTable` (`extend/checks.ts`) | added (split from `loadTables`) | ✓ | ✓ fails when the table exists; restores `fileRows` | ✓ `checks.test.ts` |
| `Session.createMissingTables` | added | ✓ | ✓ returns the names created; keeps existing tables | ✓ `session.test.ts` |
| setting `indexedJoins` (`PlannerSettings`, `kostkaSettings`) | added | ✓ | ✓ boolean, a KostkaError otherwise | ✓ `engine.test.ts`, `join-strategies.test.ts` ("with the setting indexedJoins off …" asserts no strategy was asked) |

#### Findings

1. **Note**: `src/extend/tutorials/range-join/checks.ts:210-213`
   - **What:** the spec's step 3 says the checks plan joins "with a filter on the
     probe side that leaves few rows, and with one that leaves many". Step 3's own
     checks both filter to one row (FEW, COSTLY); the "many rows" case is only
     covered by step 2's checks, which step 3 runs too.
   - **Why:** it meets the criteria as written (a `worthIt` that always says no
     fails step 2's checks), so this is not blocking.
   - **Do:** nothing needed; optionally say in the file's header comment that
     step 2's checks are the "many probe rows" case for step 3.
2. **Note**: `src/extend/tutorials/range-join/checks.ts:109-138`
   - **What:** `expectSqliteRows` sorts both row lists (`sorted`) and then compares
     them as a multiset by key, so the sort only orders the shown rows; `key` and
     `show` are the same function.
   - **Why:** small clarity cost in code a learner may read.
   - **Do:** optional: drop `key` and use `show`.
3. **Note**: the local tier took 80 s here (`test:changed -- main`, with the new file
   at about 16 s). Ad hoc task 05 already owns bringing it back under a minute.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-06 03:21 | 51 | 107k |
| 1 | review | 2026-12-06 04:13 | 3 | 118k |
