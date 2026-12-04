# 0007: Two test tiers, affected tests, and CI on task branches

- **Status:** Accepted (2026-12-03); its local groups and CI jobs superseded by 0012
- **Project:** `work/fast-local-tests/spec.md`
- **Affects:** `package.json`, `tools/test.mjs`, `tools/affected-tests.ts`,
  `test/helpers/tier.ts`, `test/helpers/steps.ts`, `.github/workflows/deploy.yml`,
  `.claude/settings.json`, `.claude/skills/` (`implement-task`, `review-task`,
  `run-project`, `plan-tasks`), `AGENTS.md`

## Context

`npm test` ran every test: 511 tests in 38 files. CI ran them in about 33 s. The
machine the agents work on (a Raspberry Pi: 4 cores, 906 MB of RAM) needed about
6 minutes. Agents ran the full suite several times per task, and reviewers again, so
waiting for tests was a large part of every task. Every change ran every test, even
one that most tests never reach.

## Decision

Tests run in two tiers, and the full one runs only on CI:

- **The local tier** (`npm test`) runs every test file, but only a small, fixed part of
  the large matrices of cases. It takes about 45 s on the Pi.
- **The full tier** (`npm run test:full`) runs every case, as `npm test` did before.
  CI runs it.
- **`npm run test:changed`** runs, in the local tier, only the test files that reach a
  changed file.
- **CI runs on task branches.** An implementor pushes its branch to
  `task/<project>/<task-id>` at checkpoints, and a task merges into `main` only when CI
  passed on its last commit.

## Design

```mermaid
flowchart LR
  subgraph local [this machine]
    C[npm run test:changed<br/>while working] --> T[npm test<br/>local tier, about 45 s]
  end
  T -->|git push origin HEAD:refs/heads/task/...| CI
  subgraph CI [GitHub Actions on task/**]
    F[type check + npm run test:full] --- L[npm run tla]
  end
  CI -->|passed on the last commit| M[merge into main, delete the branch]
```

**Tiers.** `test/helpers/tier.ts` exports `full` (true when `KOSTKA_TESTS=full`) and
`pick(cases, local)`. A test names the cases the local tier keeps next to the full
list, so the choice is visible where the cases are, and it is the same on every run.
The TPC-DS, SSB and taxi test files run only in the full tier: their setup alone
takes 13–50 s here. Each says why in its first comment, and `README.md` lists them.
The recovery tests use `test/helpers/steps.ts` (`stepsToDone`) to pick only stops that
come before the query is done, so each loop asserts that it reached every stop it
picked.

**The local runner.** On the Pi, time goes mostly to starting processes: each Node
process costs about 1 s of CPU, and uses 1.3–1.5 cores. Cutting cases alone left the
local tier at about 67 s. So `tools/test.mjs` splits the test files into 4 groups with
Node's `--test-shard`, runs each group in one process (`--test-isolation=none`), the
groups side by side, and keeps Node's compile cache in `.cache/node`. Files in a group
share a process, so tests keep their state in their own objects. The full tier stays
plain `node --test`, one process per file.

**Affected tests.** `tools/affected-tests.ts` reads every `.ts` and `.tsx` file in
`test/` and `src/` (`readSources`), follows their relative imports (static and
`import("…")`) from each test file, and selects the test files that reach a changed
file. It takes the changed files from git: since `HEAD`, or since a given commit. A
change to `package.json`, `tsconfig.json`, `tools/test.mjs`, or an unknown file in
`test/helpers/` runs every test. Tests that read `src/` as text instead of importing it
(`test/architecture.test.ts`) are selected by any change under `src/`
(`READS_AS_TEXT`). It runs what it selected through `tools/test.mjs`. Most tests
import `src/node.ts`, which reaches both engines, so a change in `core/` still runs
most files.

**CI on task branches.** `.github/workflows/deploy.yml` runs on pushes to `main` and
`task/**`, and on pull requests. On a task branch only the `test` job (type check and
full tier) and the `tla` job run; `build` and `deploy` are `main` only. A newer push
to a task branch cancels the run of the commit before it; on `main` nothing is
cancelled. `.claude/settings.json` allows agents to push to `task/**` and to delete
those branches, and nothing else. The skills say who runs what: the implementor runs
`test:changed` while working and `npm test` before pushing, and checks the CI run of
its last commit (`gh run list --commit <full id>`, `gh run watch --exit-status`); the
reviewer checks that run; the orchestrator merges only when it passed, then deletes
the remote branch.

## Consequences

- A local run takes under a minute, and a change runs only the tests it can affect.
- Some cases run only on CI: a bug only they catch shows up after a push, not before.
  An implementor whose CI run fails on such a case adds a cheap version of it to the
  local tier when that is possible.
- A task can't merge without GitHub: when CI or `gh` can't be reached, the
  orchestrator stops and tells the user.
- Task branches are pushed to GitHub, so work in progress is visible there.
- The full tier, the golden fixture and every test from before are unchanged.

## Alternatives considered

- **One tier, made faster** (cached data, less swapping): the full matrix would still
  be far above a minute on the Pi.
- **A random sample of cases locally:** different runs would test different things,
  and a failure might not repeat.
- **Node's `--test-name-pattern` or `--test-only`** to choose the local cases: the
  choice would live on the command line, away from the cases.
- **Vitest's `--changed`:** a new dependency and a rewrite of every test, for what a
  small import-graph script does.
- **Waiting for CI after every change:** checkpoints let agents go on working; only
  the last commit must pass.
