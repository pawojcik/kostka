---
id: 12-local-tier-under-a-minute-again
status: in-progress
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
