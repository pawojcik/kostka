---
id: 01-local-tier
status: approved
depends_on: []
origin: planned
---

# 01: A local tier under 60 s, and the full tier for CI

## Goal

`npm test` runs a minimal local tier that finishes in under 60 s on this machine, and
`npm run test:full` runs every test, as `npm test` did before; CI runs the full tier.
Serves G1 and G2, and G5 for the README.

## Context

Read the spec (`work/fast-local-tests/spec.md`), above all **Tiers**, **Failures and
limits** and **Compatibility**. Start by measuring: time each test file on its own
here (`node --test <file>`), and note its peak memory (`/usr/bin/time -v`). Then
decide what the local tier cuts. Record the measurements before and after in the Log.
The slow suites on CI are listed in the spec's Context; start from
`test/loaders/tpcds.test.ts`, `test/loaders/ssb.test.ts`, `test/loaders/taxi.test.ts`,
`test/engines/spark/planner.test.ts`, `test/engines/spark/execution.test.ts`,
`test/api/sql-vs-sqlite.test.ts`, `test/execution/metrics.test.ts` and the recovery
tests in `test/engines/kostka/execution.test.ts`.

Note: `LEARNINGS.md` says a full run takes about 6 minutes. Until this task is done,
run the full suite with a 600000 ms timeout, as that learning says.

## Acceptance criteria

1. `test/helpers/tier.ts` exports `full` (true when `KOSTKA_TESTS=full`) and `pick`;
   `test/helpers/tier.test.ts` shows that `pick` returns every case in the full tier
   and exactly the named cases in the local tier, the same on every call. Checked by:
   that test, run in both tiers.
2. `npm test` finishes in under 60 s on this machine: the median of 3 runs of
   `time npm test` with nothing else heavy running (no TLC, no other test run, no dev
   server). The Log has the 3 times and each file's time before and after. Checked by:
   running it.
3. Every test file runs at least one test in the local tier, except files listed in
   `README.md` as full only, each with its reason in its first comment. Checked by:
   `npm test`'s output, compared with the list of test files.
4. `npm run test:full` runs every test `npm test` ran at the commit before this task
   (511 tests, none skipped), with the same names. Checked by: the two runs' summaries
   and a diff of their test names.
5. Where a test loops over cases, it still asserts that the loop reached every case
   `pick` gave it. Checked by: review of each test that uses `pick`.
6. The `test` job in `.github/workflows/deploy.yml` runs `npm run test:full`. Checked
   by: the workflow file, and CI passing after the merge.
7. `README.md`'s Tests explains the two tiers, how to run each, what the local tier
   cuts, and which files run only in full. Checked by: review.
8. The type check passes, `npm run test:full` passes, and `npm run build` succeeds.

## Log

### Round 1: implementation (2026-12-02)

**Commit:** `d8c538e` on branch `worktree-agent-a41d15fbcd445140f`.

**Assumptions checked.**
- The base passed: every file passed on its own before any change (the "before" column
  below; 511 tests, none skipped).
- There are 40 test files, not 38 (`find test -name '*.test.ts'`); 42 with the two new
  ones.
- `/usr/bin/time` is not on this machine. Times and peak memory were measured with a
  small Python script (`os.wait4`'s `ru_maxrss`: the largest process of the file).
- The recovery loops stop "at any step" up to `events.length`, but a run is `done`
  well before that (kostka's shuffle join: done after 78 steps, 97 events), so the old
  loops always ended on `if (e.done) break`. The new `test/helpers/steps.ts`
  (`stepsToDone`, tested in `test/helpers/steps.test.ts`) counts the steps to done,
  and the loops list exactly the stops before it: the same stops as before in the
  full tier, and each one is now reached (asserted).

**Design, and what departs from the spec.**
- `test/helpers/tier.ts`: `full` and `pick(cases, local, inFull = full)`; `local` is
  an index list or a predicate. An index outside the list, or a local tier with no
  case, fails the test (a bug in it, not a case to skip). A single test or a whole
  file that runs only in the full tier is declared under `if (full)`.
- Cutting cases was not enough. With every cut that keeps each file running, plain
  `node --test` (a process per file, 3 at once) took 67–86 s: CPU is the limit
  (`user` 3m35s for a 67 s run, about 90% of 4 cores), and each Node process costs
  about a second of CPU to start and warm up. Two changes beyond the spec's candidates:
  - **Node's compile cache** (`NODE_COMPILE_CACHE=.cache/node`, git-ignored): a small
    file's run goes from 2.9 s to 1.4 s.
  - **`tools/test.mjs`** runs `npm test` as 4 groups side by side, each one process
    (`node --test --test-isolation=none --test-shard=i/4`), prints each group's output
    as it ends, then the totals, and exits 1 on any failure (checked with a test that
    fails on purpose: exit 1, "failed: group 3/4"). A group is stopped after 10
    minutes (a hang). The full tier stays a plain `node --test`, a process per file.
    Files in a group share a process; the README says so. The local tier's test names
    are the same in a grouped run and in a run with a process per file (a diff of the
    two outputs is empty).
- **Full tier only** (each says why in its first comment; listed in README's Tests):
  `test/loaders/tpcds.test.ts` (setup about 50 s), `test/loaders/ssb.test.ts` (about
  13 s) and `test/loaders/taxi.test.ts` (about 15 s). SSB is still generated in the
  local tier, by the Spark-style planner's test.
- What the local tier keeps: SQL vs SQLite on kostka config 4 (3 workers × 2 nodes)
  and Spark config 12 (2 executors × 3 slots), the latter shared with the barriers
  test (`LOCAL_CONFIGS`, `LOCAL_SPARK_CONFIGS` in `test/helpers/sql-cases.ts`); the
  golden fixture on config 2 (4 nodes) with 1 core; one stop per recovery test
  (kostka: index 4 of its stops; Spark: revenue per city at stop 3, where a stage is
  resubmitted and a fetch fails; executors: index 4); metrics: the sort that spills,
  one stop per engine (kostka after 2 steps, Spark after 4: where `ahead` holds for
  each); the planner: no SSB Q4.1 at 0.1, and only SSB Q2.1's stages (no TPC-DS).
- The barriers test asserted `checked > 300`, which holds only over all 405 runs. It
  now asserts that every (query, configuration) pair ran and `checked > runs` (660 >
  405 in the full tier, stricter than 300; true in the local tier too).
- `AGENTS.md`'s Commands said `npm test` runs all tests, no longer true: I changed
  that line and added `npm run test:full`. The rest of AGENTS.md, the skills and the
  "6 minutes" learning are left for tasks 02 and 03.
- Added first comments to `test/engines/kostka/execution.test.ts`,
  `test/loaders/ssb.test.ts` and `test/loaders/taxi.test.ts`, which had none.

**Criteria.**
1. `test/helpers/tier.test.ts` (6 tests): `full` follows `KOSTKA_TESTS`; `pick` gives
   every case in the full tier and exactly the named ones, in order, in the local tier
   (both through `inFull`), the same on every call; bad indexes and an empty local
   pick fail. Passed in both tiers (`npm test` and `npm run test:full`).
2. `time npm test`, nothing else heavy running: **44.3 s, 43.6 s, 44.7 s** (median
   44.3 s). Each file alone, sequentially, a process per file (before: no compile
   cache, every case; after: compile cache, local tier):

   | file | before | peak | after | peak |
   |---|---|---|---|---|
   | `test/api/golden.test.ts` | 17.0s | 158MB | 6.3s | 111MB |
   | `test/api/sql-vs-sqlite.test.ts` | 35.3s | 169MB | 7.6s | 128MB |
   | `test/architecture.test.ts` | 1.4s | 78MB | 1.0s | 58MB |
   | `test/catalog/catalog.test.ts` | 1.5s | 84MB | 0.8s | 53MB |
   | `test/cluster/account.test.ts` | 1.4s | 82MB | 0.8s | 51MB |
   | `test/cluster/blocks.test.ts` | 1.1s | 68MB | 0.7s | 50MB |
   | `test/cluster/cluster.test.ts` | 1.4s | 83MB | 0.8s | 51MB |
   | `test/cluster/config.test.ts` | 3.0s | 100MB | 1.4s | 69MB |
   | `test/cluster/loop.test.ts` | 1.5s | 90MB | 0.8s | 52MB |
   | `test/cluster/metrics.test.ts` | 1.6s | 94MB | 0.9s | 53MB |
   | `test/cluster/node.test.ts` | 1.5s | 86MB | 0.9s | 54MB |
   | `test/cluster/resource.test.ts` | 1.2s | 68MB | 0.7s | 51MB |
   | `test/core/functions.test.ts` | 3.9s | 117MB | 2.4s | 81MB |
   | `test/core/kernels.test.ts` | 1.5s | 89MB | 0.8s | 51MB |
   | `test/engines/kostka/engine.test.ts` | 2.3s | 96MB | 1.1s | 61MB |
   | `test/engines/kostka/execution.test.ts` | 35.3s | 170MB | 16.9s | 131MB |
   | `test/engines/kostka/worker/memory.test.ts` | 1.2s | 76MB | 0.8s | 51MB |
   | `test/engines/spark/driver.test.ts` | 3.3s | 108MB | 1.9s | 79MB |
   | `test/engines/spark/execution.test.ts` | 68.5s | 187MB | 17.5s | 155MB |
   | `test/engines/spark/executor/memory.test.ts` | 1.2s | 77MB | 0.8s | 51MB |
   | `test/engines/spark/executor.test.ts` | 3.4s | 104MB | 1.9s | 80MB |
   | `test/engines/spark/planner.test.ts` | 101.3s | 191MB | 11.4s | 144MB |
   | `test/execution/cluster.test.ts` | 6.1s | 144MB | 4.5s | 122MB |
   | `test/execution/metrics.test.ts` | 22.3s | 185MB | 10.9s | 146MB |
   | `test/execution/registry.test.ts` | 3.0s | 101MB | 1.5s | 69MB |
   | `test/execution/toy-engine.test.ts` | 2.6s | 99MB | 1.3s | 66MB |
   | `test/execution/transfers.test.ts` | 5.1s | 148MB | 3.7s | 120MB |
   | `test/execution/units.test.ts` | 5.7s | 147MB | 4.2s | 119MB |
   | `test/helpers/steps.test.ts` | - | - | 1.8s | 79MB |
   | `test/helpers/tier.test.ts` | - | - | 0.7s | 51MB |
   | `test/loaders/csv.test.ts` | 5.8s | 229MB | 4.3s | 201MB |
   | `test/loaders/ssb.test.ts` | 40.9s | 189MB | 1.2s (full only) | 64MB |
   | `test/loaders/taxi.test.ts` | 46.8s | 256MB | 1.3s (full only) | 69MB |
   | `test/loaders/tpcds.test.ts` | 107.2s | 290MB | 1.2s (full only) | 64MB |
   | `test/sql/compiler.test.ts` | 4.1s | 109MB | 2.6s | 85MB |
   | `test/sql/names.test.ts` | 3.6s | 108MB | 2.1s | 82MB |
   | `test/sql/plan.test.ts` | 1.6s | 91MB | 0.7s | 51MB |
   | `test/storage/storage.test.ts` | 1.9s | 93MB | 1.4s | 68MB |
   | `test/storage/writer.test.ts` | 3.6s | 109MB | 2.2s | 82MB |
   | `test/ui/charts.test.ts` | 1.2s | 74MB | 0.8s | 51MB |
   | `test/ui/runners.test.ts` | 1.0s | 67MB | 0.7s | 49MB |
   | `test/ui/session.test.ts` | 6.9s | 146MB | 5.2s | 127MB |

   Sum: 557 s before, 107 s after (178 s of CPU). The three loaders after are full
   only (0 tests locally). `npm test` before the change took about 6 minutes.
3. A TAP run of each file alone in the local tier: every file runs at least one test
   (`test/sql/plan.test.ts` has the fewest, 1), except the three full-only loaders
   (0), listed in README's Tests with their reasons in their first comments.
4. `npm run test:full`: 519 tests, 519 passed, 0 skipped, in 4m50s here. Names (its
   spec output against the TAP runs of the base): all 511 names of the base are
   there, and the only new ones are the 8 tests and 2 suites of
   `test/helpers/tier.test.ts` and `test/helpers/steps.test.ts`.
5. Every test that loops over picked cases asserts it reached each one:
   `tried`/`reached` equals the stops picked (kostka recovery ×2, Spark recovery and
   executors, metrics), the barriers test counts every (query, configuration) pair,
   and the planner asserts each picked case's data was loaded. Loops that register
   tests (golden, metrics runs, planner cases) and the SQL vs SQLite inner loop have
   no `break` or `continue`, so they reach every case.
6. `.github/workflows/deploy.yml`, job `test`: `run: npm run test:full`. CI is to be
   checked after the merge.
7. README: the intro and Layout name `npm test`, `test:full` and `tools/test.mjs`;
   Tests explains the two tiers, how to run each, `pick` and `if (full)`, what the
   local tier cuts, the full-only files, and the groups.
8. Type check: passes. `npm run test:full`: passes (519). `npm run build`: succeeds.

**Gotchas.**
- CPU, not waiting, limits a test run on this machine: a Node process uses about
  1.3–1.5 cores (GC and JIT threads), so 3 files at once already fill 4 cores.
  Cutting cases alone stalled at about 67 s; one process per group of files
  (`--test-isolation=none`) and Node's compile cache got it to 44 s.
- `--test-shard` with `--test-isolation=none` splits files by their place in the
  sorted list: 3 groups were badly balanced (55 s), 4 were fine (42 s).
- A recovery loop up to `events.length` only stops before `done`, which comes well
  before the last event: count the steps to `done` (`stepsToDone`), not events.
- `node --test <files> --test-reporter=tap`: an option after the files is ignored, so
  `npm run test:full -- --test-reporter=tap` does not change the reporter.
- The worktree guard refused commands that `cd` to the main checkout, multi-line
  heredoc edits, and `git` in a compound command; write scripts to the scratchpad with
  the Write tool and run them plainly. It also refuses edits to the task file in the
  main checkout (this entry is in the scratchpad, for the orchestrator).

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-02 22:00 | 66 | 238k |

### Round 1: review of d8c538e..d8c538e (2026-12-02)

**Verdict:** Approved

Checks run in the worktree: the type check passes; `npm test` passes (332 tests);
`npm run test:full` passes (519 tests, 0 skipped, 4m39s); `npm run build` succeeds.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `tier.ts` exports `full` and `pick`; tested in both tiers | Met, tested | `test/helpers/tier.test.ts` (6 tests: both tiers through `inFull`, the same on every call, bad index and empty local pick); passed in `npm test` and in the full run |
| 2 | `npm test` under 60 s, median of 3 | Met, not tested | ran it 3 times with nothing else heavy running: 48.3 s, 44.3 s, 44.9 s (median 44.9 s). A timing on this machine is not a practical test. The Log has the per-file times before and after |
| 3 | every file runs a test locally, except the listed full-only files | Met, not tested | ran each of the 42 files alone with `KOSTKA_TESTS=local`: every file runs ≥ 1 test (`test/sql/plan.test.ts` has 1) except `tpcds`, `ssb` and `taxi` loaders, each with its reason in its first comment and listed in README's Tests. This is the check the criterion names |
| 4 | `test:full` runs the 511 tests of the base, same names, none skipped | Met, not tested | ran the base (`git archive main`) and the branch's full tier with TAP: 511 vs 519, 0 skipped in each; a diff of the sorted names shows only the 8 tests and 2 suites of `tier.test.ts` and `steps.test.ts` added, nothing removed |
| 5 | loops assert they reached every picked case | Met, tested | kostka recovery ×2 and Spark recovery, executors, metrics: `tried`/`reached` equals `stops.length`; barriers: `runs` equals queries × configurations; planner: asserts each picked case's data was loaded. The new stop lists (from `stepsToDone`) give the same stops as the old `if (e.done) break/continue` loops in the full tier: checked by reading each loop |
| 6 | CI's `test` job runs `npm run test:full` | Met, not tested | `.github/workflows/deploy.yml:39`; CI to be checked after the merge, as the criterion says |
| 7 | README's Tests explains the tiers | Met, not tested | review: README Tests (the two tiers, how to run each, `pick` and `if (full)`, the cuts, the full-only files, the groups); intro and Layout updated |
| 8 | type check, `test:full`, build | Met, tested | run by me, see above |

`tools/test.mjs` on a failure: I added a test that fails on purpose (then removed it):
exit 1, "local tier: 333 tests, 332 passed, 1 failed", "failed: group 3/4".

#### Domain concepts

No domain concept in `src/` is added or changed. Test helpers added:

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `full`, `pick`, `LocalCases` (`test/helpers/tier.ts`) | added | ✓ | ✓ (bad index and empty local pick fail with a message) | ✓ `tier.test.ts` |
| `stepsToDone` (`test/helpers/steps.ts`) | added | ✓ | ✓ (bounded by `MAX_STEPS`) | ✓ `steps.test.ts` |
| `LOCAL_CONFIGS`, `LOCAL_SPARK_CONFIGS` | added | ✓ | ✓ (checked by `pick`'s index check) | through `sql-vs-sqlite` and barriers |

#### Findings

1. **Should fix**: `README.md:1337-1338`
   - **What:** after the inserted "What the full tier checks:", the old paragraph was not
     rewrapped: line 1338 ends after "(on kostka," and is much shorter than its
     neighbours.
   - **Why:** `LEARNINGS.md`, "Scripted text replacements break lines": rewrap a
     paragraph whole.
   - **Do:** rewrap that paragraph (lines 1337-1341) to the file's width.
2. **Note**: `README.md:1301-1303`
   - **What:** "CI on every push" — the workflow runs on pushes to `main` and on pull
     requests only (task 03 adds `task/**`). And the full tier took 4m39s here (the
     base 5m28s), not "about 6 minutes".
   - **Do:** say "CI on every push to `main`" (task 03 can widen it), and "about 5
     minutes".
3. **Note**: `tools/test.mjs:58-62`
   - **What:** the totals' parsing (`count`) and the exit code have no automated test;
     I checked them by hand with a failing test. Like `tools/build.mjs` and
     `tools/tla.mjs`, it is a script with top-level effects, so a test would need a
     refactor; not required here.
| 1 | review | 2026-12-02 23:06 | 17 | 89k |
