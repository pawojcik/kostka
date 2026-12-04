---
id: 12-local-tier-under-a-minute-again
status: approved
depends_on: [09-tutorials-and-docs]
origin: "adhoc: at the end of the project, `npm test` on main took 61-66 s in 3 runs (461 tests, up from 396), over the under-a-minute promise in AGENTS.md and the README, which still say about 43 s"
---

# 12: The local test tier runs in under a minute on the Pi again

## Goal

`npm test` (the local tier) finishes in under 60 s on the Pi, measured, without
dropping what it checks from the full tier, and `AGENTS.md` and the README state the
measured time. Serves the spec's "Where the checks run" (the local checks stay fast).

## Context

- Task 10 of this project brought it from 66.6 s to about 43 s: `tools/test.ts` runs
  2 groups balanced by measured seconds per file (`SLOW_FILES`); `pick` in
  `test/helpers/tier.ts` chooses which cases of a slow loop run locally. Read its
  header and README's Tests section.
- Since then tasks 04-09 added tests (prefetch, 2-core runs, golden entries for 2
  cores, the coordinator and worker unit tests, trace tests). On main at the end of
  the project: 66, 61 and 64 s in 3 runs, 461 tests, with about 250 MB of memory
  free (the Pi is bound by memory: run nothing else heavy while timing).
- Measure first: each test file alone in the local tier, slowest first; check that
  `SLOW_FILES` still matches (files that grew, new slow files counted as 1 s) and how
  balanced the 2 groups are. Then fix what the numbers show: re-measure the table,
  fewer cases of a slow loop locally (`pick`; the full tier on CI keeps all), a
  shared expensive setup, smaller data in the local tier. Not: deleting tests, or
  moving a behaviour out of the local tier when it has no other local check.

## Acceptance criteria

1. `npm test` finishes in under 60 s on the Pi, in 3 runs in a row with nothing else
   heavy running. Checked by: the 3 times, in the Log, with the slowest files before
   and after.
2. The full tier's test count on CI is the same as on `main` before the task (or the
   Log explains each change). Checked by: CI runs' counts before and after, in the Log.
3. Each behaviour a test file checks still has at least one case in the local tier.
   Checked by: the review of the diff of `test/`.
4. `README.md` and `AGENTS.md` state the local tier's time as measured.
5. The type check and `npm run lint:prose -- main` pass; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|

### Round 1: implementation (2026-12-04)

Commit a72f51c on `task/node-workers-prefetch/12-local-tier-under-a-minute-again`;
CI run https://github.com/pawojcik/kostka/actions/runs/47348890638 passed (type
check, the full tiers of the tests and of `npm run tla`).

**Measured first** (each file alone, `KOSTKA_TESTS=local node --test <file>`, on the
Pi): the slowest were `kostka/execution` 22.4 s (in `SLOW_FILES` as 12.3),
`spark/execution` 16.8, `kostka/trace` 13.0 (as 3.1), `spark/planner` 11.6,
`metrics` 11.1, `sql-vs-sqlite` 8.6, `golden` 8.4; new slow files not in the table:
`worker/prefetch` 5.4, `worker/worker` 3.4, `coordinator` 2.5, `spark/executor` 2.4,
`spark/driver` 2.3. So the 2 groups were far apart: a first `npm test` on main gave
groups of 42.5 and 57.8 s, 58.2 s in all.

**What changed:**
- `SLOW_FILES` in `tools/test.ts` measured again (the 22 files over about 2 s), slowest
  first.
- `test/engines/kostka/trace.test.ts`, "among the traces: a split that finishes with a
  piece prefetched…": it stopped the run after 0, 3, 6, … steps until it found both
  kinds of split (16 runs, 5.0 s). Now the stops are a `pick` of every third step
  before the run is done (`stepsToDone`): the full tier still tries them in order
  until both are found; the local tier tries only 36 and 45, the two that find them
  (1.2 s). The file went from 13.0 to 4.4 s.
- `test/loaders/csv.test.ts`, "reads a file with more rows than fit on the call
  stack": 200,000 rows instead of 300,000, in both tiers (6.5 s of a group, now about
  2 s less). The spread overflows from about 150,000 arguments here
  (`Math.max(...new Array(n))`: 125,000 ok, 150,000 overflows); with the loop in
  `src/loaders/csv.ts` replaced by `Math.max(0, ...rows.map((r) => r.length))` the
  test fails with `RangeError: Maximum call stack size exceeded` at 200,000 (seen,
  then restored).
- Tried and dropped: sharing the rows with no stop among the three "a piece
  prefetched, or not" tests of `kostka/execution` saved almost nothing (their time
  is the scouting run), so it was reverted.

**Criteria:**
1. `npm test` 3 runs in a row, nothing else heavy running: 53.9, 48.6 and 48.7 s
   (groups 49.4/53.4, 44.7/48.2, 44.5/48.1 s); 461 tests, all passed. Before: 58.2
   and 55.7 s here (the orchestrator measured 61-66 s on main). Slowest files before
   and after: above (`kostka/trace` 13.0 → 4.4 s, `csv` 4.9 → 3.9 s alone).
2. Full tier's counts on CI: main's run 47345854464 had 532 + 57 + 60 = 649 tests
   (kostka-and-the-rest, loaders, spark); this task's run 47348890638 has the same
   532 + 57 + 60. No test added or removed: only the cases inside two tests changed.
3. Each behaviour keeps a local case: the trace test still runs a stop that finds a
   split finishing with a prefetched copy and one that fails for a piece not
   prefetched; the CSV test still overflows the stack with the spread.
4. `README.md` (the intro, the Tests section's local tier, what the local tier cuts,
   the groups paragraph) and `AGENTS.md` (Commands) say about 49 to 54 s; the README's
   list of what the local tier cuts names the trace test's two stops.
5. Type check passes; `npm run lint:prose -- main` passes; CI passed on a72f51c.

**Gotchas:**
- The groups are not balanced by the files' alone times alone: group 2 (27 files) is
  still 3.5-4 s slower than group 1 (24 files) with equal counted seconds, so small
  files cost more than the 1 s they are counted as when run in a group.
- The Pi's times move by about 5 s between runs with the same code (memory free
  varied from 150 to 350 MB), so a margin under 60 s matters.
- A shell command with a `'` inside a heredoc, or a `git` with `;` chains, is refused
  by the worktree guard; write such edits with the Edit tool.
| 1 | implement | 2026-12-04 14:39 | 23 | 122k |

### Round 1: review of d3ebc41..a72f51c (2026-12-04)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47348890638 on a72f51c: passed

Checks run in the worktree: the type check passes, `npm run build` passes,
`npm run lint:prose -- main` passes. One `npm test` of my own, with 137 MB of memory
free: 52.6 s wall time, including npm's start, exit 0.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `npm test` under 60 s, 3 runs | Met, tested | the Log's 53.9, 48.6, 48.7 s; my run: 52.6 s |
| 2 | full tier's test count unchanged | Met, tested | CI counts in the Log (532 + 57 + 60 both); the diff adds and removes no `test(`, only cases inside two tests |
| 3 | each behaviour keeps a local case | Met, tested | `trace.test.ts`: the local tier keeps stops 36 and 45 and still asserts both `finished` and `failed`, so it fails if they stop finding them; `csv.test.ts` runs 200,000 rows in both tiers, over the spread's overflow (the Log shows the mutation failing at 200,000) |
| 4 | README and AGENTS.md state the time | Met | `README.md` intro and Tests section, `AGENTS.md` Commands: "about 49 to 54 s" |
| 5 | type check, lint:prose, CI | Met, tested | above |

#### Domain concepts

None added or changed: the change touches tests, the test runner's table and docs.

#### Findings

1. **Note**: `test/loaders/csv.test.ts:39`
   - **What:** 200,000 rows is about 1.3 times the spread's overflow seen on the Pi
     (between 125,000 and 150,000). A machine or Node with a larger stack could let
     `Math.max(...rows)` pass at 200,000, and the test would no longer guard the loop
     in `src/loaders/csv.ts:239`.
   - **Why:** a test must fail when what it checks breaks (AGENTS.md, Code and tests).
   - **Do:** nothing now; if Node's stack grows, raise the count again.
2. **Note**: `test/engines/kostka/trace.test.ts:232`
   - **What:** the local indexes `[12, 15]` are tied to this query's schedule. A change
     to scheduling or prefetch moves them, and the local tier then fails on the final
     asserts, not silently. That is the right failure; the comment names the steps, so
     the fix is easy to find.
   - **Do:** nothing.
3. **Note**: `README.md`, the groups paragraph: "so 4 groups swap (55-87 s, with fewer
   tests) where 2 do not" reads a little oddly; "where 2 groups fit in memory" would
   say why. Optional.
| 1 | review | 2026-12-04 15:02 | 2 | 60k |
