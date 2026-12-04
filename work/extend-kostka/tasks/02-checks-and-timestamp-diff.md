---
id: 02-checks-and-timestamp-diff
status: in-progress
depends_on: [01-extension-api]
origin: planned
---

# 02: Checks, and the `timestamp_diff` tutorial's content

## Goal

A tutorial is data in the repository: its steps, starter code, reference solution
and checks. `runChecks(tutorial, step, source)` says, check by check, whether a
reader's code meets a step. The `timestamp_diff` tutorial exists, and its checks
pass on its reference solution and fail on its starter code. Serves G2 and G4.

## Context

- Read the spec: "Checks", "The tutorial: `timestamp_diff`" (the semantics, both unit
  kinds, the three steps), and the limits on a run's output (at most 10 differing
  rows, 2 KB per message).
- New: `src/extend/checks.ts` (`Check`, `CheckContext`, `CheckFailure`,
  `runChecks`), `src/extend/tutorials/index.ts` and
  `src/extend/tutorials/timestamp-diff/` (`tutorial.ts`, `starter.ts`,
  `solution.ts`, `checks.ts`). `starter.ts` and `solution.ts` are source text for
  the loader (task 01), not modules that the build imports. Read them as text in
  Node tests. For the browser, the build must include their text, for example with an
  esbuild text loader for those files (`tools/build.mjs`); nothing in the browser
  uses this until task 04.
- A step may add starter code at a marked place in the reader's code (see the spec,
  The Learn tab). Define the marker here, in `tutorial.ts`'s types, and say how a
  step's starter is merged in.
- `CheckContext` gets its `Database` and its reference `SqlDb` from the caller.
  `extend/` must not import `node:sqlite` or sqlite-wasm; the tests pass
  `openNodeSqlite()`, and the check worker (task 03) passes sqlite-wasm.
- A step's checks include every earlier step's checks.
- Fixed units are compared with SQLite: `(unixepoch(e) − unixepoch(s)) / n`, in
  integer division, which rounds toward zero. Calendar units are compared with a
  table of expected values written in the checks. Look at how
  `test/api/sql-vs-sqlite.test.ts` and `test/helpers/compare.ts` hand timestamps to
  SQLite.
- The trips table for step 3 is small and made by the check itself (a few dozen
  rows over two files), not the NYC taxi download.
- `README.md`'s "Extending kostka" section: how a tutorial and its checks are
  written.

## Acceptance criteria

1. For each step of the `timestamp_diff` tutorial, `runChecks` fails at least one of
   that step's own checks on the starter code, with the earlier steps' code taken
   from the solution. `runChecks` on the reference solution passes every check of
   every step. Checked by: a test in `test/extend/`, with node:sqlite.
2. Each check of the tutorial fails on a copy of the solution broken the way it is
   about:
   - rounding away from zero;
   - the month rule without the day-of-month adjustment;
   - the unit's case not ignored;
   - null not passed through;
   - a date argument refused;
   - an unknown unit returning null instead of failing.
   There is one broken copy per check, each failing that check, and the test asserts
   that every check is failed by at least one copy. Checked by: a test in
   `test/extend/`.
3. The reference solution's `timestamp_diff` gives the values in the tutorial's
   table. It also gives the same rows as SQLite for fixed units over the trips table,
   on both engines, and with a node stopped while the query runs (the same rows as
   without the stop). Checked by: a test in `test/extend/`.
4. `runChecks` reports a check that throws something other than a CheckFailure as
   failed with that error's message, and runs the checks after it. A failed install
   fails every check with the install's error. Checked by: a unit test of
   `runChecks`.
5. A CheckFailure about rows shows at most 10 differing rows, and a message is cut
   at 2 KB. Checked by: a unit test.
6. `runChecks` leaves no extension installed when it returns, whether the checks
   passed, failed or the install failed. Checked by: a unit test (`lookupFunction`
   after the run).
7. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
