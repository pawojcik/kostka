# Fast local tests, full tests on CI

- **Status:** Done (2026-12-03)
- **Affects:** `package.json`, `test/` (a new `test/helpers/tier.ts`, and the heavy test
  files), `tools/affected-tests.ts` (new), `tools/test.mjs` (new), `.github/workflows/deploy.yml`, `README.md`
  (Tests), `AGENTS.md`, `LEARNINGS.md`, `.claude/skills/implement-task/SKILL.md`,
  `.claude/skills/review-task/SKILL.md`, `.claude/skills/run-project/SKILL.md`,
  `.claude/skills/plan-tasks/SKILL.md`

## Context

`npm test` runs every test: 511 tests in 38 files. CI runs them in about 33 s. This
machine (a Raspberry Pi: 4 cores, 906 MB of RAM, often about 200 MB free) needs about
6 minutes. `node --test` runs 3 files at once, each in its own Node process, and
several files build large data sets in memory: TPC-DS, SSB and NYC taxi, each loaded
and copied into SQLite, with every example query run on 1, 4 and 8 nodes. Most of the
time is spent in a few suites (seconds on CI): the Spark-style planner (9.5 and 5.0),
TPC-DS (9.3), Spark-style recovery (5.9), NYC taxi (5.7), SQL against SQLite (5.5),
SSB (5.0), Spark-style stages as barriers (3.6), every node's metrics (3.2).

Agents run the full suite before they change anything, while they work, and before
they report, and reviewers run it again. At 6 minutes a run, waiting for tests is a
large part of every task (see `LEARNINGS.md`: "The full test suite takes about 6
minutes"). Every change also runs every test, even one to the workbench that most
tests never touch.

## Goals

1. **G1: A local tier.** `npm test` runs a minimal set: every test file runs, but
   large matrices of cases run a small part of their cases. On this machine it
   finishes in under 60 s.
2. **G2: The full tier on CI.** `npm run test:full` runs every test, as `npm test` does
   today. CI runs it, and only CI needs to.
3. **G3: Only the affected tests.** `npm run test:changed` runs, in the local tier, only
   the test files that depend on a file changed since `HEAD` (or since a given commit).
4. **G4: CI checks task branches.** Pushing a task's branch to GitHub runs the full tier,
   the type check and `npm run tla` on it, without building or deploying. Implementors
   push at checkpoints and go on working while CI runs; a task is merged only when CI
   passed on its last commit.
5. **G5: The workflow says so.** `AGENTS.md`, `README.md` and the skills say which tier to
   run when, and how to push and check a branch.

## Non-goals

- No test is deleted, and no assertion is weakened in the full tier.
- No change to `src/`, unless a measurement shows a test is slow because of the code
  (then it is recorded, not fixed here).
- No change to `npm run tla`: it stays a separate check.
- No speedups for the full tier on CI (33 s is fine).
- Pull requests: the workflow keeps running on them as it does now; this project does
  not start using them.

## Design

### Tiers

```mermaid
flowchart LR
  subgraph local [this machine]
    C[npm run test:changed<br/>while working] --> T[npm test<br/>local tier, under 60 s<br/>before pushing]
  end
  T -->|git push origin HEAD:task/...| CI
  subgraph CI [GitHub Actions]
    F[npm run test:full<br/>every case] --- K[type check] --- L[npm run tla]
  end
  CI -->|green on the last commit| M[merge into main]
```

A test file asks for its tier through one small module, `test/helpers/tier.ts`:

- `full`: true when the environment variable `KOSTKA_TESTS` is `full`.
  `npm run test:full` and CI set it.
- `pick(cases, local)`: all `cases` in the full tier. In the local tier, only the ones
  named by `local` (an index list or a predicate), so it is clear in the test which
  ones run here. The choice is fixed, not random: the same cases every run.

Every test file keeps running in the local tier, with at least its cheapest case. A
file that cannot (its setup alone takes too long here) may run only in the full tier.
Such a file says why in its first comment and is listed in `README.md`'s Tests.

What the local tier cuts is decided by measuring, in task 01, not guessed here. The
candidates are:
- the loaders' "every example query on 1, 4 and 8 nodes" (TPC-DS, SSB, taxi);
- recovery tests that stop a node every 3 steps (stop at fewer steps);
- the configurations of `test/api/sql-vs-sqlite.test.ts`;
- the Spark-style planner tests;
- the number of files `node --test` runs at once (`--test-concurrency`), set so the
  local tier does not swap.

The rule "assert that a loop over cases reaches every case it is meant for" still
holds. In the local tier, the loop must reach every case `pick` gave it.

### Only the affected tests

`tools/affected-tests.mjs` reads the import graph: from each `test/**/*.test.ts`,
the relative imports (`import … from "…"`, `import("…")`), transitively, through
`test/` and `src/`. It takes the changed files from git: changed since `HEAD`
(staged, unstaged and untracked), or since a commit given as an argument
(`npm run test:changed -- main`). Then it runs `node --test` on the test files whose
graph contains a changed file, in the local tier.

- A change to a file no test reaches (a README, a skill) runs nothing, and says so.
- A change to `package.json`, `package-lock.json`, `tsconfig.json`, or a file in
  `test/helpers/` that it cannot place runs the whole local tier.
- It prints which test files it runs and why (the changed file each one reaches).

Most tests import `src/node.ts`, which reaches both engines, so a change in `core/`
still runs most files. That is correct, not a flaw to work around.

### CI on task branches

`.github/workflows/deploy.yml` runs on pushes to `main` and to `task/**`, and on pull
requests. The `test` job runs the type check and `npm run test:full`, and the `tla`
job runs `npm run tla`. `build` and `deploy` stay `main` only.

An implementor pushes its worktree's branch to `task/<project>/<task-id>`
(`git push -f origin HEAD:refs/heads/task/<project>/<task-id>`) at checkpoints: when a
part of the task works, and when it reports. It does not wait. It checks the result
before reporting (`gh run list --branch task/<project>/<task-id> --commit <sha>`, and
`gh run watch <id> --exit-status`), and names the run in its report. The reviewer checks
that the run on the branch's last commit passed. The orchestrator merges only then,
and deletes the remote branch after merging.

```mermaid
sequenceDiagram
  participant I as Implementor
  participant G as GitHub (CI)
  participant R as Reviewer
  participant O as Orchestrator
  I->>G: push task/<project>/<id> (checkpoint)
  Note over I: goes on working, runs test:changed
  I->>G: push (last commit)
  G-->>I: run passed (gh run watch)
  I->>O: done, with the run's URL
  O->>R: review
  R->>G: run on the last commit passed?
  R-->>O: approved
  O->>O: git merge --ff-only
  O->>G: delete task/<project>/<id>
```

### Failures and limits

- CI is down, or `gh` is not logged in: the implementor says so in its report, and
  the orchestrator stops before merging and tells the user. It does not merge without
  a green run.
- A CI run fails on a test the local tier skipped: the implementor fixes it like any
  failing test. When it shows that the local tier missed something it should cover
  cheaply, it adds that case to the local tier.
- The 60 s target is measured with nothing else heavy running: no TLC, no other test
  run, no `npm run dev`.

### Compatibility

`npm test` runs fewer cases than today. Everything that ran before still runs in
`npm run test:full` and on CI. The golden fixture test runs in both tiers. Task
branches are pushed to GitHub, which is outward-facing: running a project already
means pushing, and the user asked for this. The learning "The full test suite takes
about 6 minutes" is replaced.

### Workbench and docs

No workbench change. `README.md`'s Tests explains the tiers, `test:changed`, which
cases the local tier runs and which files run only in full, and the CI checks on
`task/**`. `AGENTS.md`'s Commands lists `npm test`, `npm run test:full` and
`npm run test:changed`. Its Workflow says what to run when: `test:changed` while
working, `npm test` before pushing, CI for the full tier. "Done means" changes to: CI
passed on the last commit.

## Exit criteria

1. (G1) `npm test` finishes in under 60 s on this machine: the median of 3 runs with
   nothing else heavy running, and every test file runs at least one test, except the
   full-only files listed in `README.md`. Checked by: `time npm test`, and its output
   compared with the list of test files. Tasks: 01.
2. (G1) A test file's local cases come from `pick`, and a test of `tier.ts` shows
   that `pick` returns all cases in the full tier and the named ones in the local
   tier. Checked by: `test/helpers/tier.test.ts`. Tasks: 01.
3. (G2) `npm run test:full` runs exactly the tests that `npm test` ran before this
   project: 511 tests, none skipped. Checked by: its summary, compared with the summary
   of `npm test` at the commit before this project. Tasks: 01.
4. (G3) `npm run test:changed` with only `src/ui/app/tutorial.tsx` changed runs only
   the test files that import it, transitively; with only `README.md` changed it runs
   nothing; with `package.json` changed it runs the whole local tier. It names the
   files and why. Checked by: `test/tools/affected-tests.test.ts`, which runs the
   graph function on these cases with no git. Tasks: 02.
5. (G4) A push to `task/fast-local-tests/<id>` runs the type check, `npm run test:full`
   and `npm run tla` on GitHub, and does not build or deploy. Checked by: the run of
   task 03's own branch. Tasks: 03.
6. (G5) `AGENTS.md`, `README.md`, `implement-task`, `review-task`, `run-project` and
   `plan-tasks` say which tier to run when, and that a task merges only with a green CI
   run on its last commit. The learning about 6-minute runs is replaced. Checked by:
   review. Tasks: 01, 02, 03.

## Alternatives considered

- **Keep one tier, and only make it faster** (cached data, less swapping): even at its
  best, the full matrix on this machine would be far above 60 s. The user chose a
  minimal local set, with the full set on CI.
- **A random sample of cases locally:** different runs would test different things, and
  a failure might not repeat. A fixed choice is easier to reason about.
- **Node's own `--test-only` or test name patterns** to pick the local tier: the choice
  would live on the command line, away from the cases. `pick` keeps it next to them.
- **Waiting for CI after every change:** a run takes a few minutes with the queue.
  Checkpoints let agents go on working, and the last commit is what must pass.

## Unreachable goals

None.

## Changes during execution

- **01-local-tier:** cutting cases alone left `npm test` at about 67 s, because the CPU
  was the limit: each Node process costs about 1 s of CPU to start and uses 1.3–1.5
  cores. So the local tier also uses Node's compile cache (`.cache/node`) and a runner,
  `tools/test.mjs`, that runs the test files as 4 groups side by side, each in one
  process (`--test-isolation=none --test-shard=i/4`). The full tier stays plain
  `node --test`, one process per file. The TPC-DS, SSB and taxi test files run only in
  the full tier (their setup alone takes 13–50 s here).
- **02-affected-tests:** the script is `tools/affected-tests.ts`, not `.mjs`, so the
  type check covers it and its test imports it with types. It runs the selected files
  through the local tier's runner, `tools/test.mjs`, which now takes a list of files
  (in up to 4 groups). Tests that read `src/` as text instead of importing it
  (`test/architecture.test.ts`) are selected by any change under `src/`
  (`READS_AS_TEXT`).
- **03-ci-on-task-branches:** agents could not push until the user added permission
  rules in `.claude/settings.json` (pushing and deleting `task/**` branches only). On
  `task/**`, a newer push cancels the run of the commit before it; `main` is never
  cancelled.
