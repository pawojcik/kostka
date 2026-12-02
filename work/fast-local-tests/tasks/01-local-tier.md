---
id: 01-local-tier
status: in-progress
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

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
