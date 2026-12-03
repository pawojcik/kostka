---
id: 10-local-tier-under-a-minute
status: approved
depends_on: [01-ci-matrix-and-tla-tiers]
origin: "adhoc: the local tier grew to 67.8 s (382 tests) at the end of coordinator-tla-model, over its one-minute promise; every later task and review runs it or test:changed, and the user asked to cut wall time"
---

# 10: The local test tier runs in under a minute on the Pi again

## Goal

`npm test` (the local tier) finishes in under 60 s on the Pi, measured, without
dropping what it checks from the full tier, and `npm run test:changed` stays quick for
a typical one-module change. This keeps the loop of every later task short. Serves
the spec's "Where the checks run" (agents rely on CI, and the local checks stay
fast).

## Context

- `tools/test.mjs` (the local tier), `test/helpers/tier.ts` (`full`, `pick`: which
  cases run locally), `tools/affected-tests.ts` (`npm run test:changed`),
  `README.md`'s Tests section, `AGENTS.md`'s Commands ("under a minute").
- At the end of the last project, `npm test` took 67.8 s for 382 tests on the Pi.
  Measure first: each test file's time in the local tier (a reporter or
  `--test-reporter=spec` with durations), and name the slowest files before
  deciding what to change. Fixes that keep coverage: fewer cases of a slow loop in
  the local tier (`pick`; the full tier on CI keeps all), sharing an expensive setup
  between tests of a file, a smaller data size in the local tier. Not: deleting
  tests, or moving a whole behaviour out of the local tier when it has no other
  local check.
- Run one heavy thing at a time on the Pi (no TLC while timing tests).

## Acceptance criteria

1. `npm test` finishes in under 60 s on the Pi, in 3 runs in a row with nothing else
   heavy running. Checked by: the 3 times, in the Log, with the slowest files before
   and after.
2. Every test of the full tier still runs on CI: the count of tests CI's full tier
   runs is the same as on `main` before the task (or the Log explains each change).
   Checked by: the CI run's test counts before and after, in the Log.
3. Each behaviour a test file checks still has at least one case in the local tier.
   Checked by: the review of the diff of `test/`.
4. `README.md`'s Tests section and `AGENTS.md` state the local tier's time as
   measured.
5. The type check passes; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-04)

**Commits:** 6e68843 (the runner, the test cuts, the docs), 12decbc (the final times in
a comment, no cast in the runner's test), on
`task/node-workers-prefetch/10-local-tier-under-a-minute`. CI of 12decbc passed:
https://github.com/pawojcik/kostka/actions/runs/47228283574 (and of 6e68843:
https://github.com/pawojcik/kostka/actions/runs/47227456359).

**Measured first.** `npm test` on `main`: 66.6 s, 389 tests. Each file alone
(`KOSTKA_TESTS=local node --test <file>`), slowest first: kostka/execution 17.6 s,
spark/execution 17.5, spark/planner 11.2, execution/metrics 10.8, api/sql-vs-sqlite 7.6,
api/golden 6.2, ui/session 5.3. 46 files, 114 s summed. Two causes:
- **Unbalanced groups:** `--test-shard` splits by position in the sorted list, and both
  execution tests (17.6 + 17.5 s) fell in group 4. The groups summed 29 / 16 / 19 / 50 s
  alone; group 4 took 65.8 s of the 66.6.
- **Memory, not cores:** each group alone takes 18-20 s and grows to 150-210 MB
  (maxRSS). The Pi has 906 MB, and the agent's `claude` process holds about 350 MB.
  With 4 groups balanced (about 34 s of CPU each), runs took 55.4, 74.2 and 86.8 s
  (swapping, kswapd, load 7.5). With 3 groups: 45.5 s. With 2 groups: 42.7, 43.1,
  43.6 s.

**What changed:**
- `tools/test.mjs` → `tools/test.ts`: TypeScript, so its split can be unit-tested. The
  main script runs under `import.meta.main`, as `tools/ci.ts` does. `GROUPS = 2`. The
  groups are made by `localGroups`: the files slowest first (by name on a tie), each to
  the group with the fewest seconds so far. The seconds come from `SLOW_FILES` (17
  files over 2 s, each measured alone on the Pi), and 1 s for every other file. The
  split is deterministic: it depends only on the file list and the table. A name in
  `SLOW_FILES` that is not a test file stops the run with a message (`staleSlowFiles`).
  Each group's header line prints its file count and counted seconds. `package.json`,
  `tools/affected-tests.ts` (`RUNS_EVERY_TEST`, the spawn) and
  `test/tools/affected-tests.test.ts` now name `tools/test.ts`.
- `test/tools/test.test.ts` (new, 7 tests): the order files are handed out in, ties by
  name, fewer files than groups, a count below 1 throws, the repository's files each in
  exactly one of GROUPS groups with totals within the slowest file's seconds of each
  other, `SLOW_FILES` names only existing files, and a stale name is reported. Seen
  failing: with `<` flipped to `>` in the choice of group, 3 of the 7 fail.
- `test/engines/kostka/execution.test.ts`, "a join that multiplies rows emits them in
  batches of at most batchRows": now `s1` (100 rows, one file) × `d` (500 rows) with
  `batchRows: 100`, instead of `f` (4000 rows) × `d` with 1000. That is 50,000 rows out
  of one input batch, checked to be at least 500 batches: the same behaviour at 1/40 of
  the rows, in both tiers (5.3 s → 0.6 s). Seen failing: with the flush at
  `src/engines/kostka/physical/operators/join.ts:141` changed to `batchRows * 1e9`,
  the test fails.
- `test/engines/spark/execution.test.ts`, "stages are barriers": the local tier runs
  only the queries with a join (`pick(…, (sql) => / join |, orders o, /.test(sql))`, 9
  of 27). They have the most stages, and they are the only ones with broadcast jobs.
  The full tier runs all 27 as before, and every query still runs on that configuration
  locally in `test/api/sql-vs-sqlite.test.ts`. 5.3 s → 2.0 s. The "checked > runs" check
  still holds locally. The file's header comment says so.

**Criteria:**
1. Three runs in a row of the final code, with nothing else heavy running: **46.1,
   43.7 and 42.4 s** (396 tests). Before: 66.6 s. The slowest files after (each alone):
   spark/execution 16.5 s, kostka/execution 12.3 s, spark/planner 11.2, metrics 10.8
   (the rest unchanged).
2. CI's full-tier test counts. `main` (run 47224046367): spark 60, kostka-and-the-rest
   459, loaders 57: 576. This branch (run 47228283574): 60, 466, 57: 583. The 7 more
   are the new `test/tools/test.test.ts`. No test was removed; the full tier runs every
   case it ran before.
3. No test was removed or moved out of the local tier. The barrier test keeps 9
   queries locally; the multiplies-rows test runs in both tiers on less data.
4. `README.md` (the intro, Layout, and Tests: the local tier's time, why 2 groups, how
   they are balanced, the barrier cut, `tools/test.ts`) and `AGENTS.md` (Commands) say
   about 43 s.
5. The type check passes; CI passed on the last commit (run 47228283574, every job).

**`test:changed`:** a one-line change to `src/engines/spark/driver/task-scheduler.ts`
selects 27 files (it reaches `src/node.ts`): 46.7 s in 2 groups. A narrower change runs
fewer files, in up to 2 groups.

**Departures:** none from the task. ADR 0007 still describes `tools/test.mjs` and its 4
`--test-shard` groups as they were built then; the orchestrator may want an ADR note.

**Gotchas:**
- On the Pi the local tier is bound by memory, not cores: 4 test processes swap while
  an agent session holds about 350 MB. Measure a group's maxRSS (`--import` a module
  that prints `process.resourceUsage().maxRSS` on exit) before adding parallelism.
- `--test-shard` splits by position in the sorted list, so two slow files can land in
  one group. Per-file times from a reporter (`test:pass` events at nesting 0, with
  `data.file`), or from running each file alone, show it.
- `npm test` times vary by 20 s or more with the machine's memory state: measure 3
  runs.
- The worktree guard refuses a Bash command that both edits a file and runs `git`
  (even `git checkout <file>` after a `sed`): run them in separate calls.

### Round 1: review of 6e68843..12decbc (2026-12-04)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47228283574 on 12decbc: passed

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `npm test` under 60 s on the Pi, 3 runs | Met, not tested | the implementor's 46.1, 43.7, 42.4 s and the slowest files before and after, in the Log; my `npm run test:changed -- main` (it selects every file, since `package.json` and `tools/test.ts` changed): 396 tests in 45.4 s, groups counted as 66.4 and 66.2 s. A wall-time test isn't practical: it depends on the machine. |
| 2 | the full tier's test count on CI is unchanged, or explained | Met, tested | CI logs, checked: run 47224046367 (main) 459 + 60 + 57 = 576; run 47228283574 466 + 60 + 57 = 583; the 7 more are `test/tools/test.test.ts`. The barrier test still runs all 27 queries in the full tier (`pick` returns every case when `full`). |
| 3 | each behaviour keeps a local case | Met, tested | diff of `test/`: no test removed. "stages are barriers" keeps the 9 join queries locally (I listed which of the 27 the regex selects: the joins, the comma join and the cross join); "a join that multiplies rows" runs in both tiers. I ran the new query alone: `HashProbe(cross)` reads s1's 100 rows in 1 batch and emits 50,000 rows in 500 batches, so the comment and the assertion match what happens. |
| 4 | README and AGENTS state the measured time | Met | `README.md` (intro, Layout, Tests) and `AGENTS.md` (Commands) say about 43 s; no stale `tools/test.mjs` or `--test-shard` left outside `adr/`. |
| 5 | type check; CI on the last commit | Met | `tsc --noEmit … --noUnusedLocals --noUnusedParameters` passes, `npm run build` passes; CI run above passed on 12decbc. |

#### Domain concepts

None: the change is in the test tooling (`tools/test.ts`) and tests, not in a domain layer. `localGroups`, `fileSeconds` and `staleSlowFiles` have header and doc comments that match the code, state their postcondition (every file in exactly one group, none empty) and are unit-tested in `test/tools/test.test.ts`, including the repository's own files and a stale name.

#### Findings

1. **Note**: `adr/0007-test-tiers-and-ci-on-task-branches.md:5,57-70`
   - **What:** ADR 0007 still names `tools/test.mjs` and its 4 `--test-shard` groups.
   - **Why:** ADRs record what was built at the time, so it is not wrong, but a reader following it to the code finds a different runner.
   - **Do:** the orchestrator decides at the end of the project whether to write a short ADR (or a "Superseded in part by" line) for the 2 balanced groups.
2. **Note**: `test/engines/spark/execution.test.ts:161`
   - **What:** the local cases are chosen by matching the SQL text (`/ join |, orders o, /`). A new join query written another way (say `, users u,`) would not be picked locally.
   - **Why:** it only narrows the local tier; the full tier runs every query, and `pick` refuses an empty choice.
   - **Do:** nothing now; if the list of queries grows, consider picking by indexes or a named list in `sql-cases.ts`.
3. **Note**: `tools/test.ts:352`
   - **What:** `SLOW_FILES` holds measured seconds that will drift as tests change.
   - **Why:** the header says to measure them again when the printed group times drift apart, and a stale name stops the run, so drift is visible, not silent.
   - **Do:** nothing.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 00:05 | 29 | 146k |
| 1 | review | 2026-12-04 00:34 | 3 | 78k |
