---
id: 05-local-tier-under-a-minute
status: approved
depends_on: [04-range-join-tutorial]
origin: "adhoc: after task 03 merged, npm test took 75.9, 59.8 and 59.3 s on the Pi in 3 runs in a row (691 tests), over the one minute AGENTS.md promises (47-51 s before this project); task 04 adds more"
---

# 05: The local tier under a minute again

## Goal

`npm test` (the local tier) takes under a minute on the Raspberry Pi again, with the
full tier still running every case. It serves no spec goal directly; it keeps the
loop every later task runs fast.

## Context

- After task 03 merged, three runs of `npm test` in a row in the main checkout took
  75.9 s, 59.8 s and 59.3 s (691 tests). Before this project: 47-51 s (583 tests).
- This project added, among others: `test/sql/rules.test.ts`,
  `test/extend/rules.test.ts` (in `SLOW_FILES`, 2.5 s), `test/extend/expr-plan.test.ts`,
  `test/engines/kostka/` tests of join strategies and `IndexedProbeOp`, the "Skip
  files" tutorial's tests (6.9 s locally, in `SLOW_FILES`), and task 04's range join
  tutorial tests (`test/extend/range-join.test.ts`, about 16 s locally; its reviewer
  saw a local run of 80 s). Measure each file alone first
  (`KOSTKA_TESTS=local node --test <file>`) and find where the time went, before
  choosing a fix.
- The tools: `tools/test.ts` (`GROUPS`, `SLOW_FILES`, `localGroups`) and
  `test/helpers/tier.ts` (`pick`). Moving cases out of the local tier is allowed when
  the local tier keeps at least one case of each kind a test is about. Say for each
  moved case which local case still covers its rule.
- LEARNINGS.md on timing the Pi: state a time only from 3 runs in a row, as a range;
  at most 2 test processes at once. A tutorial's checks cost per query (compile and
  run), so fewer queries and files help more than smaller tables.
- `README.md` and `AGENTS.md` state the local tier's time ("about 47 to 51 s"):
  update both to the measured range.

## Acceptance criteria

1. Three runs of `npm test` in a row, in the worktree after the change, each take
   under 60 s, and each reports 0 failed. Checked by: the runs, their last lines
   recorded in the Log, with the memory available before each.
2. `npm run test:full` runs the same cases it ran before this task: CI's test
   counts per group are the same before and after. Checked by: CI, with the counts
   in the Log.
3. Every case moved out of the local tier names, in the Log, the local case that
   still checks its rule. Checked by: the review.
4. `SLOW_FILES` holds each file over 2 s with a time measured alone after the change.
   Checked by: the Log's measurements.
5. `README.md` and `AGENTS.md` state the new range. Checked by: grep for the old
   range finds nothing.
6. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

### Round 1: implementation (2026-12-06)

Commits `ba6b196`, `c193f0e` on `task/intermediate-tutorials/05-local-tier-under-a-minute`.
CI on `c193f0e`: https://github.com/pawojcik/kostka/actions/runs/47617061150 (passed).

**Where the time went.** Before the change, `npm test` took 65.5, 60.5 and 62.7 s
(706 tests) with 238-285 MB available. In one process (`--test-isolation=none`, every
file in turn, a reporter summing the top-level tests), the tests took 81.1 s; after
the change 66.5 s. The largest single cost was range_join's check "a condition with no
range is left to the nested loop": about 2 s of every `runChecks` of that tutorial (its
three joins of events with the bands gave 18,391, 1,045 and 12,626 rows, each run on
kostka, in SQLite and compared). The next was the sample (users and orders): about
0.56 s to generate, 17 times in the local tier. Memory flags (`--max-old-space-size`,
`--max-semi-space-size`, `--single-threaded-gc`), 3 groups, and 4 groups with 2 side by
side were tried and were no faster (61-68 s); none kept.

**Changes.**
- `src/extend/tutorials/range-join/checks.ts`: the no-range check's three joins use
  `bunched` instead of `bands` (539, 3,193 and 980 rows): the check takes about 0.5 s,
  not 2 s, in the tests and in the browser. A departure from the tutorial as task 04
  built it; the check, its message and its rule are the same. `range-join.test.ts` run
  in the full tier: 26 tests, 0 failed (its broken copy "returns a plan with one
  bound" still fails the check).
- Recovery tests reuse their clean run instead of running the query twice (the run
  whose steps `stepsToDone` counts gives the expected rows too): kostka execution
  (two tests, and `stopWhen`'s scout run in the three prefetch-stop tests), Spark
  recovery (two tests), metrics' Spark stop, timestamp_diff's stopped node. Same cases,
  both tiers.
- One sample per file, generated once, for tests that only query it: the Spark-style
  planner (4 loads to 1), Spark execution (3 to 1), the Session (4 of 6 tests; the
  first, which tests `Session.loadSample`, and createMissingTables, which creates a
  table, keep their own).
- range_join's local example join on 40 made-up trips, not 100 (ratio of times 0.02,
  under the fifth asserted; still over 10 slots with trips), and the steps' examples
  on 3,500, not 6,000 (still more trips than the 2,976 slots).
- `SLOW_FILES` measured again (each file alone, after the change).
- README (What the local tier cuts; the time) and AGENTS.md: about 52 to 56 s.

**Criteria.**
1. Three runs of `npm test` in a row in the worktree after the change (memory
   available before each: 271, 376, 397 MB): `local tier: 702 tests, 702 passed,
   0 failed, 0 skipped, in 54.3 s`, `… in 55.6 s`, `… in 52.1 s`. (Before the last
   commit, which changes only README and AGENTS.md.)
2. CI's test counts per group, main's last run (47602456946) and this task's
   (47617061150): loaders 57 and 57, spark 61 and 61, kostka-and-the-rest 822 and
   822, all passed.
3. Cases moved out of the local tier, and the local case that still checks the rule:
   - timestamp_diff "1: the starter code fails…" and "3: the starter code fails…":
     "2: the starter code fails…" (the same rule, through `addStepStarter`, which
     `test/extend/checks.test.ts` also unit-tests).
   - timestamp_diff "1: the reference solution…passes every check up to it" and
     "2: …": "3: the reference solution…", which runs every check of steps 1 to 3.
   - Spark-style "no task of a stage starts before every task of its parents has
     finished": 7 of the 9 join queries leave the local tier; it keeps the join of
     three tables (7 stages, the most) and the cross join (the only query with a
     broadcast job on the local configuration). A new assertion checks that a stage
     reading a broadcast job was checked: with the cross join left out of the pick,
     the test fails with "a stage that reads a broadcast job was checked".
4. `SLOW_FILES` holds every file over 2 s alone (`KOSTKA_TESTS=local node --test
   <file>`, after the change): kostka execution 17.0, Spark execution 12.6,
   range-join 9.4, session 7.8, sql-vs-sqlite 7.3, timestamp-diff 7.1, golden 6.6,
   metrics 6.2, pruning-ranges 5.9, Spark planner 5.3, cluster 4.6, join-strategies
   4.6, trace 4.5, tla-traces 4.4, units 4.3, prefetch 4.2, transfers 3.7, csv 3.4,
   check-worker 3.3, joins 3.1, checks 2.9, compiler 2.7, rules 2.7, worker 2.7,
   extension 2.6, functions 2.5, writer 2.2, names 2.1.
5. `grep -rn "47 to 51" README.md AGENTS.md tools test src`: nothing; both say
   "about 52 to 56 s".
6. Type check passes; `npm test` passes (above); `npm run build` succeeds;
   `npm run lint:prose -- main` passes; CI passed on `c193f0e`.

**Gotchas.**
- On the Pi the wall time follows the memory available and the CPU's temperature
  (`vcgencmd get_throttled` showed the soft temperature limit active) more than the
  work: cutting 18% of the tests' time moved `npm test` only from 60-65 s to 56-59 s
  until runs with more memory free. Measure the work in one process with a reporter
  that sums test durations (stable to about 1 s), not with `npm test` alone.
- A custom reporter's events (and TAP) arrive only at the end of an
  `--test-isolation=none` run, so per-file wall times can't be read from them; the
  per-test `duration_ms` can.
- The sample (`loadSample`) costs about 0.56 s per call, mostly Parquet writing:
  share one per file where tests only query it.

### Round 1: review of ba6b196..c193f0e (2026-12-06)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47617061150 on `c193f0e`:
passed.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | 3 runs of `npm test` under 60 s, 0 failed | Met, tested | the Log's 3 runs (54.3, 55.6, 52.1 s); my own `npm run test:changed -- main` ran the whole local tier (`tools/test.ts` changed): 702 tests, 0 failed, in 55.3 s with 246 MB available |
| 2 | full tier runs the same cases | Met, tested | CI's counts, read from the job logs: main's run 47602456946 and this run, loaders 57/57, spark 61/61, kostka-and-the-rest 822/822, 0 failed |
| 3 | each moved case names its local cover | Met | the Log names a cover for timestamp_diff's starters and solutions and for the Spark-style barrier queries. Breaking the pick (cross join left out) fails the test with "a stage that reads a broadcast job was checked": I ran it, then reverted |
| 4 | `SLOW_FILES` holds every file over 2 s, measured after | Met | the Log's measurements match `tools/test.ts`; sorted by time |
| 5 | README and AGENTS.md state the new range | Met, tested | grep for "47 to 51" / "47-51" outside `work/` finds nothing; both say "about 52 to 56 s" |
| 6 | type check, `npm test`, build, CI | Met, tested | type check passes, `npm run build` succeeds, `npm run lint:prose -- main` passes, CI green on the last commit |

#### Domain concepts

None added or changed. The one change in `src/` is data: the three queries of
range_join's no-range check now join `bunched`, not `bands`. The check's rule
(`expectJoins(…, false, …)` looks at the operator), its message and the copy it
catches stay the same. "The checks' tables reach their cases" still checks that each
query gives rows.

Other things I checked:
- Reusing the clean run is the same as before. `run()` steps until done and returns
  `result()`, so `stepsToDone(clean)` followed by `clean.result()` gives the same
  rows and step count as the two runs it replaces.
- Sharing one sample per file is safe. The tests that share it only query it;
  extensions are installed in the global registry, as before, and each test
  uninstalls its own in `finally`.
- range_join's local sizes still hold what their comments say: 3,500 trips is more
  than the 2,976 slots, and `expectFifth` still asserts more than 10 slots with
  trips.

#### Findings

1. **Should fix**: `src/extend/tutorials/range-join/checks.ts:181-183`
   - **What:** "whose low hi keeps the rows few" is hard for a learner to read: it
     sounds like a typo for "high".
   - **Why:** AGENTS.md, Writing: plain, concrete English.
   - **Do:** say what keeps the rows few, for example: "They join the bunched
     intervals, whose hi is at most 30, so few events fall below it: with the
     bands, these joins give thousands of rows each, and the check took seconds."
     Rewrap, and run `npm run lint:prose -- main`.
2. **Note**: `test/extend/timestamp-diff.test.ts:1-7`
   - **What:** the header doesn't say which cases the local tier keeps. The comment
     at the loop (line 53) does, and so does the README.
   - **Do:** nothing needed. If you touch the header anyway, add one line, as the
     Spark execution test's header has.

### Round 2: answers to review 1

Commit `0b37352`. CI: https://github.com/pawojcik/kostka/actions/runs/47618039670.

1. Should fix (the no-range check's comment): done in `0b37352`. It now reads "They
   join the bunched intervals, whose hi is at most 30, so few events fall below it:
   with the bands, these joins give thousands of rows each, and the check took
   seconds." (Each bunched hi is 21 to 30, or 15, 18 or null in the rows with a
   null bound.) `npm run lint:prose -- main` passes.
2. Note (timestamp_diff's header): done in `0b37352`. One line was added: "The local
   test tier runs step 2's starter, step 3's solution and two broken copies."

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-06 04:16 (stopped at the usage limit; resumed 07:12) | 9 after resuming | 275k |
| 1 | review | 2026-12-06 07:21 | 5 | 93k |
| 2 | implement | 2026-12-06 07:27 | 4 | (cumulative) |
