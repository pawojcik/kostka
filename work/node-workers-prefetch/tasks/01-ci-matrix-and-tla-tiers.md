---
id: 01-ci-matrix-and-tla-tiers
status: approved
depends_on: []
origin: planned
---

# 01: CI runs the tests and the model checks as parallel jobs, with a full tla tier

## Goal

CI gives a task branch its answer sooner and can check larger TLA+ instances: the full
test tier and the model checks run as parallel matrix jobs, `npm run tla` has a local
and a full tier, and TLC's speed and memory on a GitHub runner are measured, so later
tasks can size instances for CI. Serves G1 (the CI budget) and exit criterion 17.

## Context

- Spec: "Where the checks run", and "The model first" (the bullet on larger instances
  and tiers).
- `.github/workflows/deploy.yml`: today one `test` job (type check and
  `npm run test:full`) and one `tla` job (`npm run tla`, which runs every
  configuration and then the traces, and `npm run tla -- --mutations`). `build` needs
  both.
- `tools/tla.mjs`: `main()` runs every `tla/MC*.cfg`, then `checkTraces()`;
  `KNOWN`, `KNOWN_TRACES`. `tools/test.mjs` and `test/helpers/tier.ts`: the test
  tiers.
- How to split the tests: by groups of test files of similar run time (measure the
  times on CI from one run's log first, then group). How to split the model checks:
  one job per configuration, or a few small ones together; the traces and the
  mutations in jobs of their own. A matrix job that names a configuration runs
  `npm run tla -- <name>`.
- The full tla tier: a way to mark a configuration as full-tier only (a name prefix,
  a list in `tools/tla.mjs`, or a comment in its `.cfg`; pick one and document it).
  This task adds no new instance: it only makes the tier exist and empty.
- Measuring: run each existing configuration on a GitHub runner (one CI run of the
  matrix) and record TLC's distinct states per minute, with and without a liveness
  property, and its peak memory (TLC's `-Xmx` default, or what it reports). From
  that, set the budget for the slowest full-tier configuration (a number of minutes,
  with its reasoning) in `README.md`'s model section and in this task's Log.

## Acceptance criteria

1. CI runs the full test tier as at least 3 parallel jobs, and together they run
   every test file exactly once. Checked by: a CI run's jobs, and a check in the
   workflow (or a script it runs) that fails when a test file is in no group or in
   two.
2. CI runs the model checks as parallel jobs: one per configuration (or small ones
   grouped), the traces in their own, the mutations in their own; together they run
   every configuration of the local and full tiers. Checked by: a CI run's jobs, and
   a check that fails when a `tla/MC*.cfg` is in no job.
3. `build` (and so `deploy`) needs every test and tla job. Checked by:
   `deploy.yml`.
4. `npm run tla` runs the local tier and the traces as today; `npm run tla -- --full`
   runs the local and full tiers and the traces; `npm run tla -- <name>` runs one
   configuration of either tier. Checked by: running each on the Pi (with the full
   tier empty, `--full` runs what `npm run tla` runs), in the Log.
5. TLC's states per minute (safety and with liveness) and peak memory on a GitHub
   runner, and the CI budget for one full-tier configuration, are written in
   `README.md`'s model section. Checked by: the numbers come from a CI run whose id
   is in the Log.
6. `README.md` (Tests, and the model section) and `AGENTS.md` (Commands, Workflow)
   say what runs where: the local tiers on the Pi while working, the full tiers on CI.
7. The type check passes; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-03)

**Commits** (worktree branch `worktree-agent-a166efd16cac5fc92`, pushed to
`task/node-workers-prefetch/01-ci-matrix-and-tla-tiers`): 7cefee0..8a6942c. 5717eb1
and 348ce33 added temporary instances (`tla/MCMeasure*`) only to measure TLC on CI;
8a6942c removes them. The last commit's CI run:
https://github.com/pawojcik/kostka/actions/runs/47219387206 (passed). The whole run
took 65 s, against about 3 min for the old two-job run, whose `tla` job ran every check
one after another.

**Assumptions checked.** As the task says: `deploy.yml` had one `test` job (type check
and `test:full`) and one `tla` job (`npm run tla`, then `--mutations`); `tools/tla.mjs`
`main()` ran every `MC*.cfg`, then `checkTraces()`. Measured from main's run
47079950052 (job logs): the full test tier takes 29.5 s on CI; the slowest files are
TPC-DS (9.2 s), the Spark-style planner (about 13 s over its two suites), NYC taxi
(5.9 s), SSB (5.3 s), SQL against SQLite (5.0 s), Spark-style recovery and barriers
(3.7 s, 3.3 s). Each model configuration took 3-22 s on CI, the traces 48 s, the
mutations about 40 s.

**Design.**
- `tools/ci.ts` (new): `TEST_GROUPS` (3 groups, by folder or file: `spark` =
  `test/engines/spark/`; `loaders` = `test/loaders/`; `kostka-and-the-rest` = every
  other folder, listed), `testGroups(files, groups)` (places each file, and returns a
  problem for a file in no group or in two, and for a group with no file),
  `tlaJobs(configs)` (every configuration, then `--traces` and `--mutations`), and the
  readers `readTestFiles` and `readConfigs`. As a script, `node tools/ci.ts matrix`
  prints `tests=[...]` and `tla=[...]` for `$GITHUB_OUTPUT`, and exits 1 when the
  groups are wrong; `node tools/ci.ts test <group>` runs one group's full tier
  (`KOSTKA_TESTS=full`). Same shape as `tools/affected-tests.ts` (pure functions,
  `import.meta.main` script).
- `deploy.yml`: a `lists` job makes both matrices (one source of truth: a new test
  file or configuration needs no workflow change); `typecheck` is its own job; `test`
  is a matrix over the groups; `tla` is a matrix over the configurations of both
  tiers, `--traces` and `--mutations`, each under `/usr/bin/time` (peak memory and
  time in the log), with a 30-minute step limit and a last step that prints the end
  of TLC's `.out` when the check failed or was stopped. Only `--traces` runs `npm ci`.
  `build` needs `[typecheck, test, tla]`, which is every matrix job. `fail-fast: false`,
  so one run shows every failing job.
- The full tla tier: a `.cfg` line `\* Tier: full` (as mutations already use
  `\* Expect:`), read by `tier()` in `tools/tla.mjs`; any other Tier value fails every
  run. `npm run tla` checks the local tier and the traces (and names the full-tier
  configurations it left out), `--full` both tiers and the traces, `<name>` one
  configuration of either tier. The full tier is empty.
- Departure: the task allowed grouping small configurations; I kept one job per
  configuration (each takes 10-30 s with its setup, and the 16 jobs fit GitHub's 20
  concurrent ones). So "every cfg is in a job" holds by construction (`tlaJobs` is
  built from the `tla/MC*.cfg` listing), and `test/tools/ci.test.ts` checks it.

**Criteria.**
1. Run 47219387206 has `test (spark)`, `test (loaders)` and
   `test (kostka-and-the-rest)` (19-23 s each). The `lists` job runs
   `node tools/ci.ts matrix`, which fails when a test file is in no group or in two.
   Tests in `test/tools/ci.test.ts`: "reports a file in no group", "reports a file in
   two groups", "reports a group with no file", "every test file is in exactly one of
   at least 3 groups". Seen failing: with the `holders.length > 1` rule removed,
   "reports a file in two groups" fails; with the `holders.length === 0` rule removed,
   "reports a file in no group" and "a folder's path does not hold a file whose name
   only starts the same" fail.
2. Run 47219387206 has a `tla (MC…)` job for each of the 9 configurations, plus
   `tla (--traces)` and `tla (--mutations)`. Run 47213659397 also ran 4 full-tier
   configurations (`MCMeasure*`, with `\* Tier: full`) as jobs of their own, by
   `npm run tla -- <name>`. Test: "every configuration of the model is a job, and the
   traces and the mutations are jobs of their own".
3. `deploy.yml`: `build` has `needs: [typecheck, test, tla]`; `deploy` needs `build`.
4. On the Pi: `npm run tla`, with the 4 temporary full-tier configurations present,
   printed "the local tier: 4 configurations of the full tier are left out
   (MCMeasureLive, MCMeasureLive4, MCMeasureSafety, MCMeasureSafety3)", then checked
   the 9 local configurations and the traces (60 runs, 2 bad traces), exit 0, in
   about 22 min. `npm run tla -- MCLimitLive` checked one local configuration; on CI,
   `npm run tla -- MCMeasureSafety` (and the 3 others) checked full-tier ones.
   `npm run tla -- --full MCScan` is refused ("--full ... takes no names"); a
   `\* Tier: fast` line fails with a message that names the file.
   After the temporary ones were removed (full tier empty), `npm run tla -- --full`
   on the Pi at 8a6942c checked the same 9 configurations (no "left out" line) and
   the traces (60 runs, 2 bad traces), exit 0, in about 22 min: what `npm run tla`
   runs.
5. README, The model, "TLC on a GitHub runner", from run 47213659397 (the
   `tla (MCMeasure*)` jobs): safety only, about 300-350k distinct states a minute,
   steady for 30 min (`MCMeasureSafety3`, MCShuffleJoin on 3 workers on 3 nodes with
   2 stops: 11.1M states at 30 min, not done; `MCMeasureSafety`, MCShuffleJoin with a
   fourth file: 342,709 states in 49 s). With `Terminates` the search is as fast, but
   the liveness checks grow: the same 342,709-state instance took 5 min 7 s
   (`MCMeasureLive4`), about 70k states a minute end to end; `MCMeasureLive` (MCScan on
   3 nodes, 2 stops) reached 7.3M states in 30 min. Peak memory (GNU time, max RSS):
   1.6 GB (96k states), 1.9 GB (152k), 2.5-2.6 GB (343k); the 7M and 11M runs did not
   run out in 30 min. Budget: **15 minutes** per full-tier configuration (about 4M
   states safety-only, about 500k with `Terminates`), the step stopped at 30 min
   (twice the budget). The reason, in the README: a push gets its answer within about
   a quarter of an hour.
6. README: the intro paragraph, Layout (`tools/ci.ts`), The model (the tiers under
   Instances, Running it, On CI, the measurements and the budget), Tests ("What runs
   where", CI on task branches, the `npm run tla` paragraph). AGENTS.md: Workflow
   ("What to run when", "Done means") and Commands (`npm run build`'s CI sentence,
   `npm run tla`, `node tools/ci.ts test <group>`).
7. `npx tsc --noEmit -p . --noUnusedLocals --noUnusedParameters` passes; run
   47219387206 passed. `npm run test:changed -- main` (7 tests) passes. `npm run build`
   not run: no file it builds changed.

**Gotchas.**
- A colon and a space inside an unquoted `run:` value in a workflow
  (`-f "peak memory: %M"`) make the YAML invalid. GitHub then fails the run at once
  as a "workflow file issue", with no jobs, and neither `gh run view` nor the API says
  why. Check with `python3 -c "import yaml; yaml.safe_load(open('.github/workflows/deploy.yml'))"`
  before pushing.
- TLC's progress lines (states per minute) go to `.cache/tla/<name>.out`, not to the
  job's log; only a failed or stopped check prints them (the new last step).
- The worktree guard refuses commands that mix `git` with loops or `$(...)`, and an
  Edit of the task file in the main checkout: this Log was written to the scratchpad.
- On the Pi, `npm run tla` (the local tier and the traces) takes about 22 min, the
  traces about 6.5 min of it.

### Round 1: review of 7cefee0..8a6942c (2026-12-04)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47219387206 on 8a6942c: passed
(every job: `lists`, `typecheck`, 3 `test` jobs, 9 configuration jobs, `--traces`,
`--mutations`; 69 s in all).

Checks run in the worktree: the type check passes; `npm run test:changed -- main` (7
tests) passes; `npm run build` succeeds.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | full test tier in ≥ 3 parallel jobs, each file once, a check that fails otherwise | Met, tested | run 47219387206: `test (spark)` 60 tests, `test (loaders)` 57, `test (kostka-and-the-rest)` 459, all in full tier; `lists` runs `node tools/ci.ts matrix`, which exits 1 on a bad grouping; `test/tools/ci.test.ts`: "reports a file in no group", "reports a file in two groups" (asserts the exact message, so it fails without the rule), "every test file is in exactly one of at least 3 groups" |
| 2 | model checks as parallel jobs, traces and mutations their own, every cfg in a job | Met, tested | run 47219387206 has one `tla (MC…)` job per `tla/MC*.cfg` (9) plus `--traces` and `--mutations`; run 47213659397 ran 4 full-tier (`\* Tier: full`) configurations as jobs; `tlaJobs` is built from the `tla/MC*.cfg` listing; `test/tools/ci.test.ts`: "every configuration of the model is a job, ..." |
| 3 | `build` needs every test and tla job | Met, tested | `deploy.yml`: `build` has `needs: [typecheck, test, tla]` (a matrix job name covers all its legs); `deploy` needs `build` |
| 4 | `npm run tla`, `--full`, `<name>` behave as stated | Met, not tested | the Log's runs on the Pi; I read `main()` in `tools/tla.mjs`: with `--full`, `left` is empty, so `--full` runs `all` and the traces, the same as `npm run tla` when no cfg has a Tier line; a name runs `checkConfigs(names)` of either tier. An automated test isn't practical: `tools/tla.mjs` runs `main()` on import and needs Java (see finding 3) |
| 5 | TLC's states/min, memory, budget in README from a CI run | Met | I read run 47213659397's logs: `MCMeasureSafety3` at 30 min: 11,089,289 distinct states, 313,102 ds/min; `MCMeasureLive` 302-314k ds/min in the search; `MCMeasureLive4` peak 2,616,536 KB in 307.78 s. These match README, The model, "TLC on a GitHub runner", and the 15-minute budget with its reason |
| 6 | README (Tests, model) and AGENTS (Commands, Workflow) say what runs where | Met | README: intro, Layout, Instances (tiers), Running it, On CI, Tests ("What runs where", CI on task branches, the `npm run tla` paragraph); AGENTS: Workflow and Commands. One stale comment outside them: finding 1 |
| 7 | type check passes, CI passed on the last commit | Met, tested | type check run here; run 47219387206 passed on 8a6942c |

#### Domain concepts

None: the change is to CI and the tools (`tools/ci.ts`, `tools/tla.mjs`), not to a
domain layer. `tools/ci.ts` has a header comment saying what it is and how it works,
a small typed interface (`TestGroup`, `Placed`, `testGroups`, `tlaJobs`, two readers),
pure functions unit-tested without files, and the same shape as
`tools/affected-tests.ts`.

#### Findings

1. **Should fix**: `tools/test.mjs:3-4`
   - **What:** the header says "The full tier (`npm run test:full`, and CI) is a plain
     `node --test`, each file in its own process." CI no longer runs
     `npm run test:full`: it runs `node tools/ci.ts test <group>`, one group per job.
   - **Why:** AGENTS.md, Code and tests: a file's header comment says how it works,
     and must stay true; criterion 6 (say what runs where).
   - **Do:** change it to say the full tier (`npm run test:full`) is a plain
     `node --test`, each file in its own process, and that CI runs it in groups of
     files, one job each (`tools/ci.ts`).
2. **Note**: `tools/ci.ts:132`
   - **What:** the full tier's environment (`KOSTKA_TESTS: "full"`,
     `NODE_COMPILE_CACHE: ".cache/node"`) is written here and again in
     `package.json`'s `test:full`. If one changes, the other can drift.
   - **Do (optional):** a comment in `tools/ci.ts` next to the `env` that it must
     match `test:full` in `package.json`.
3. **Note**: `tools/tla.mjs:370` (`tier()`)
   - **What:** the parsing of the `\* Tier:` line and the refusal of an unknown tier
     have no automated test; they were checked by hand on the Pi (Log, criterion 4).
     A test isn't practical today, since `tools/tla.mjs` runs `main()` on import.
     When a later task adds the first full-tier instance, CI's job list will show it.

### Round 2: answers to review 1 (2026-12-04)

Commit dd9cd95. CI run https://github.com/pawojcik/kostka/actions/runs/47223683059
passed. The type check passes. `npm run test:changed -- main` passes: 389 tests,
since the change to `tools/test.mjs` runs every test file.

1. **Should fix (fixed):** the header of `tools/test.mjs` now says that the full tier
   (`npm run test:full`) is a plain `node --test`, each file in its own process, and
   that CI runs it in groups of test files, one job each (`tools/ci.ts`).
2. **Note (done):** `tools/ci.ts` has a comment next to the `env` of `test <group>`.
   It says to keep that environment the same as `test:full`'s in `package.json`.
   `package.json` can't hold a comment, so the reminder is on the `tools/ci.ts`
   side only.
3. **Note (left as is):** I agree that a test of `tier()` isn't practical while
   `tools/tla.mjs` runs `main()` on import. The first full-tier instance will show
   in CI's job list.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-03 22:53 | 66 | 199k |
| 1 | review | 2026-12-04 00:01 | 2 | 85k |
| 2 | implement (fixes) | 2026-12-04 00:02 | 2 | 6k |
