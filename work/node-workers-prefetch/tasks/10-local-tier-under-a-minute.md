---
id: 10-local-tier-under-a-minute
status: todo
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

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
