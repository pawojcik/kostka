---
id: 05-local-tier-under-a-minute
status: approved
depends_on: [04-learn-tab]
origin: "adhoc: after task 04 merged, npm test took 61-69 s on the Pi in 3 runs in a row, over the one minute AGENTS.md promises (it was 49-54 s before this project)"
---

# 05: The local tier under a minute again

## Goal

`npm test` (the local tier) takes under a minute on the Raspberry Pi again. The full
tier still runs every case. This keeps the loop that every later task runs fast;
it serves no spec goal directly, but every goal's checks run through it.

## Context

- After task 04 merged, three runs of `npm test` in a row in the main checkout took
  68.9 s, 65.4 s and 61.3 s (590 tests), with about 290 MB of memory available. The
  last project's runs took 49-54 s.
- This project added `test/extend/` (`timestamp-diff.test.ts` is in `SLOW_FILES` at
  11.8 s, `extension.test.ts` at 4.8 s, `checks.test.ts` too) and slower cases in
  `test/ui/session.test.ts` and `test/architecture.test.ts`. Measure each file alone
  first (`KOSTKA_TESTS=local node --test <file>`) and find where the time went, before
  choosing a fix.
- The tools: `tools/test.ts` (`GROUPS`, `SLOW_FILES`, `localGroups`) and
  `test/helpers/tier.ts` (`pick`: which cases the local tier keeps; the full tier keeps
  all). Moving cases out of the local tier is allowed when the local tier keeps at
  least one case of each kind a test is about (for example one engine's run of each
  example query, the other engine in the full tier). Say for each moved case which
  local case still covers its rule.
- Read LEARNINGS.md on timing the Pi: state a time only from 3 runs in a row, as a
  range; at most 2 test processes at once.
- `README.md` and `AGENTS.md` state the local tier's time ("about 49 to 54 s"):
  update both to the measured range.

## Acceptance criteria

1. Three runs of `npm test` in a row, in the worktree after the change, each take
   under 60 s, and each reports 0 failed. Checked by: the runs, their last lines
   recorded in the Log.
2. `npm run test:full` runs the same cases it ran before this task: its count of
   tests is the same as on `main` before the change (CI's runs, before and after,
   compared by test count per group). Checked by: CI, with the counts in the Log.
3. Every case moved out of the local tier names, in the Log, the local case that
   still checks its rule. Checked by: the review.
4. `SLOW_FILES` holds each file over 2 s with a time measured alone after the change.
   Checked by: the Log's measurements.
5. `README.md` and `AGENTS.md` state the new range. Checked by: grep for the old
   range finds nothing.
6. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

### Round 1: implementation (2026-12-05)

Commit `63dbf1a` on `task/extend-kostka/05-local-tier-under-a-minute`; CI passed:
https://github.com/pawojcik/kostka/actions/runs/47533971206

**Where the time went.** Before the change, in the worktree: `npm test` 63.1 s (590
tests), groups 58.2 s and 62.1 s; each file alone summed to 141 s. Profiling the slow
files: `test/engines/spark/planner.test.ts` spent 5-6 s of its 11.3 s in
`loadSsb(0.01)` (the `before` of "jobs, stages and tasks");
`test/extend/timestamp-diff.test.ts` ran 16 `runChecks` of about 0.45 s each (both
engines per check); `test/execution/metrics.test.ts` ran each of its three kinds of
check on both engines (0.7-1.8 s each). The SSB loader has no single hot spot
(Parquet writing, stats, snappy, GC), so I cut cases.

**What changed** (the full tier runs exactly what it ran before):

- `test/execution/metrics.test.ts`: the local tier runs each kind of check with one
  engine (`if (full || engine === …) test(…)`). Moved to the full tier, each with the
  local case that still checks its rule:
  - "spark, a sort that spills: at every step, each node's series are exact": the
    same test with kostka;
  - "spark: under cpu: "model", two runs give the same metrics at every step": the
    same test with kostka;
  - "kostka: a node stopped while its disk holds blocks shows nothing after the
    stop…": the same test with the Spark-style engine (its stop after 4 steps).

  The header comment said the local kostka stop was after 2 steps, while the code
  said 3: it now says what runs (Spark-style only, after 4).
- `test/engines/spark/planner.test.ts`: "jobs, stages and tasks" plans SSB Q2.1 at
  scale 0.002 in the local tier (1 s to generate, not 5), 0.01 in the full tier. Not
  a moved case: the same two tests run. At 0.002 the plan has 2 shuffles, 3
  broadcasts, a scan of 2 files, a stage that reads a hash Exchange and one that reads
  a SinglePartition, so every branch of the count runs (measured: at 0.001 no scan
  has more than one file). Two new assertions make that a check, in both tiers:
  shuffles and broadcasts both present, and a stage that scans more than one file.
  Shown to fail: at scale 0.001, "a stage scans more than one file" failed both
  tests. TPC-DS q65 at 0.01 (full tier only) has 8 shuffles, 3 broadcasts and 4-file
  scans, and passed on CI.
- `test/extend/timestamp-diff.test.ts`: broken copies in the local tier `[4, 9]` (the
  month rule without its day-of-month adjustment; null for an unknown unit), not
  `[1, 4, 7, 8, 9, 10]`. Moved: rounds away from zero ("seconds, minutes, hours…"),
  passes nulls to its code ("a null argument gives null"), refuses a date ("a date
  counts from its midnight"), does not ignore the unit's case ("the unit ignores
  case"). The local cases that still check the rule "a check fails on a copy broken
  the way it is about" are the two kept copies; each moved check itself still runs
  locally in "3: the reference solution of the step passes every check up to it"
  (and step 1's check in "1: …"), and "every check is failed by at least one broken
  copy" checks the kept ones locally and all 12 in the full tier. In "the checks'
  other ways to fail", the local tier leaves out case 1 (an error that names none of
  the units): case 2 (an error that leaves out "second") goes through the same branch
  of the check ("which does not name …").
- `tools/test.ts`: `SLOW_FILES` measured again (each file alone,
  `KOSTKA_TESTS=local node --test <file>`, after the change); it now holds the 23
  files over 2 s, from `test/engines/kostka/execution.test.ts` 18.3 to
  `test/sql/names.test.ts` 2.1. Three files measured under 2 s left it:
  `coordinator.test.ts` 1.97, `spark/executor.test.ts` 1.90, `spark/driver.test.ts`
  1.83. The sum of all files alone went from 141 s to 131 s; the groups are counted
  as 80.6 s and 80.7 s.
- `README.md` (intro and Tests: "about 47 to 51 s"; "What the local tier cuts":
  metrics, the planner's scale, timestamp_diff's copies) and `AGENTS.md` (Commands).

**Criteria:**

1. Three runs of `npm test` in a row in the worktree (291, 381, 409 MB available
   before each): `local tier: 583 tests, 583 passed, 0 failed, 0 skipped, in 50.5 s`,
   `… in 47.7 s`, `… in 47.4 s`. Each under 60 s, 0 failed. (A fourth, through
   `npm run test:changed`, which reached every file: 50.1 s.)
2. Full-tier test counts per CI group, main's run before the change
   (https://github.com/pawojcik/kostka/actions/runs/47531853090) and this task's run:
   loaders 57 / 57, kostka-and-the-rest 666 / 666, spark 61 / 61, 0 failed. Locally
   in the full tier too: metrics 10 tests (as on main), timestamp-diff 25 (as on
   main), both passing.
3. Each moved case and its local cover: listed above.
4. `SLOW_FILES`: above; the measurements are in `tools/test.ts`.
5. `grep -rn "49 to 54" README.md AGENTS.md tools src test tla` finds nothing.
6. Type check passes; `npm test` passes (above); `npm run build` succeeds;
   `npm run lint:prose -- main` passes; CI passed on `63dbf1a`.

**Gotchas:**

- `sort -rn` and `awk`'s printf follow the locale on this machine (Polish: a decimal
  comma), so a table of seconds made with them comes out as `7,0`: run them with
  `LC_ALL=C`.
- `loadSsb(0.01)` takes about 5 s on the Pi and `loadTpcds(0.01)` about 25 s; a
  plan's shape changes with the scale (0.001: one file per table; 0.01: 4 shuffles, 2
  broadcasts). A test that loads generated data in the local tier should take the
  smallest scale whose plan still reaches its rules, and assert that it does.
- The guard refused the Edit of the task file in the main checkout: this Log entry is
  in the scratchpad.

### Round 1: review of 63dbf1a (2026-12-05)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47533971206 on `63dbf1a`:
passed

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | 3 runs of `npm test` under 60 s, 0 failed | Met, tested | the Log's runs (50.5, 47.7, 47.4 s); my `npm run test:changed -- main` reached every file: 583 passed, 0 failed, 57.7 s with 294 MB available |
| 2 | full tier runs the same cases | Met, tested | CI counts per group, read from the logs: main's run 47531853090 on `8fac668` (the merge base) and this run: loaders 57/57, kostka-and-the-rest 666/666, spark 61/61 |
| 3 | each moved case names its local cover | Met | the Log lists metrics (3 cases), timestamp_diff (4 copies, and case 1 of "other ways to fail"); the planner's scale is not a moved case |
| 4 | `SLOW_FILES` holds each file over 2 s | Met | the Log's measurements, in `tools/test.ts` |
| 5 | README and AGENTS state the new range | Met, tested | `grep -rn "49 to 54\|49-54"` outside `work/` finds nothing |
| 6 | type check, tests, build, CI | Met, tested | type check, build and `lint:prose -- main` pass here; CI passed |

I broke the planner's scale on purpose (0.001 in the local tier): both tests fail
with "a stage scans more than one file", so the new assertions guard the scale.

#### Domain concepts

None: the change touches only tests, `tools/test.ts`'s times and docs.

#### Findings

1. **Should fix**: `README.md:1939`
   - **What:** "each kind of check with one engine … not with both" is not quite true:
     the empty table check still runs with both engines in the local tier (the
     header of `test/execution/metrics.test.ts` says so correctly).
   - **Why:** docs say what the code does now (AGENTS.md, Writing).
   - **Do:** add "(the empty table with both)" or similar to that sentence, and
     rewrap.
2. **Note**: `test/execution/metrics.test.ts:63,74,86`
   - **What:** the tier choice is made with `if (full || engine === …) test(…)`,
     not with `pick`, which `test/helpers/tier.ts` names as the way a test picks
     its cases. It reads clearly and is visible where the cases are, so it can
     stay; `pick` would also check that the local tier keeps at least one case.
3. **Note**: `AGENTS.md:99`, `README.md:28,1914`
   - **What:** my run through `test:changed` (every file) took 57.7 s with 294 MB
     available, above the stated 47 to 51 s. The range comes from 3 runs in a row as
     LEARNINGS.md asks, so it stands; the margin under a minute is small when memory
     is low.

### Round 2: answers to review 1

Commit `a927abc`; CI: https://github.com/pawojcik/kostka/actions/runs/47534809264

1. **Should fix** (README, the metrics in "What the local tier cuts"): fixed in
   `a927abc`. The sentence now reads "the series of the sort that spills and two runs
   alike with kostka only, one stop with the Spark-style engine only, and the empty
   table with both", rewrapped; `npm run lint:prose -- main` passes. I looked for the
   same claim elsewhere: the header of `test/execution/metrics.test.ts` already names
   the empty table with both engines, and the Log of round 1 lists only the three
   moved cases.
2. **Note** (`if (full || engine === …)` rather than `pick`): left as it is. Each
   engine's loop keeps at least one test locally, and the choice is written next to
   each test.
3. **Note** (the margin under a minute when memory is low): no change. The range is
   from 3 runs in a row, as LEARNINGS.md asks.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-05 15:40 | 28 | 133k |
| 1 | review | 2026-12-05 16:10 | 3 | 66k |
| 2 | implement | 2026-12-05 16:14 | 4 | 140k (cumulative) |
