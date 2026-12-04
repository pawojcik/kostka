---
id: 02-checks-and-timestamp-diff
status: approved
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

### Round 1: implementation (2026-12-05)

Commits 3b54f65, 99c0513 on `task/extend-kostka/02-checks-and-timestamp-diff`. CI of
the last: https://github.com/pawojcik/kostka/actions/runs/47448713273.

**What was built.** `src/extend/checks.ts` (`Check`, `CheckContext`, `CheckFailure`,
`CheckTable`, `CheckResult`, `CheckEnv`, `runChecks`, `loadTables`, `expectRows`,
`referenceRows`, `cutMessage`, `MAX_SHOWN_ROWS` = 10, `MAX_MESSAGE_BYTES` = 2048);
`src/extend/tutorial.ts` (`Tutorial`, `Step`, `stepMarker`, `addStepStarter`,
`stepOf`); `src/extend/tutorials/index.ts` (`TUTORIALS`);
`src/extend/tutorials/timestamp-diff/` (`tutorial.ts`, `checks.ts`, `starter.ts`,
`solution-1.ts`, `solution-2.ts`, `solution.ts`). `tools/build.mjs` copies each
tutorial's `starter.ts` and `solution*.ts` to `docs/tutorials/<id>/` (ignored by
git). `tsconfig.json` maps `"kostka"` to `src/extend/api.ts`, so the solutions are
type checked, and leaves out `starter.ts` (unfinished on purpose: an unused
`kostka` parameter). README: "Tutorials and checks" under Extending kostka, the
Layout, and extend/'s imports. Two test files in `SLOW_FILES`.

**Departures from the spec, and why.**
- One reference solution per step (`solution-1.ts`, `solution-2.ts`, and
  `solution.ts` after step 3), where the spec has one `solution.ts`. Criterion 1
  needs each step's start "with the earlier steps' code taken from the solution",
  and step 3 changes code that step 1 wrote (the unit's lookup and what an unknown
  unit gives), so the code after an earlier step can't be cut out of the final
  file. Each `Step` names its solution file; the Learn tab can show the step's own.
- The shared types (`Tutorial`, `Step`, the marker) are in `src/extend/tutorial.ts`,
  not the tutorial's own `tutorial.ts`, which only defines `TIMESTAMP_DIFF`.
- The marker is a line `// @step <n>`: `addStepStarter` replaces it with the step's
  starter, or appends the starter when the reader deleted the marker. Step 2 adds a
  `monthsBetween` stub; steps 1 and 3 add none.
- The starter and solutions reach the browser as files the build copies (for the
  page to fetch), not through an esbuild text loader: the same file names work in
  Node and in the browser, and no bundle carries code no page uses yet.
- `runChecks` takes a 4th argument, `env: { db, reference }` (the task's context
  says the caller gives both). The tutorial declares its tables (`Tutorial.tables`:
  `one`, `pairs`, and `trips`, 36 rows in 2 files, made by code in `checks.ts`);
  `runChecks` loads them before installing.
- Fixed units are compared with `(e - s) / n` on SQLite columns of microseconds,
  not `unixepoch`: that is how the tests hand timestamps to SQLite, and it covers
  milliseconds and microseconds too. The reference SQLite's columns are declared
  `integer`, since node:sqlite binds a JS number as a double and `/` on doubles
  doesn't round.
- Results carry `step` (the step a check belongs to) and, for a failure, `line`
  (an `ExtensionError`'s line, for the editor).

**Criteria.**
1. `test/extend/timestamp-diff.test.ts`, "each step › n: the starter code fails one
   of its own checks, and passes the earlier steps'" (n = 1, 2, 3: step 1 is
   `starter.ts`; step n > 1 is `solution-(n-1).ts` with step n's starter added) and
   "n: the reference solution of the step passes every check up to it" (step 3's
   is `solution.ts`: 12 checks).
2. Same file, "each check fails on a solution broken the way it is about": 12
   broken copies, one per check (all six the criterion names, plus a float return,
   rounding down, no microsecond, forward-only month adjustment, quarters rounded
   down, hours in ms); each asserts its check failed and that at least 6 others
   passed (so the copy loads); "every check is failed by at least one broken copy".
   The local tier runs the six the criterion names; the full tier all 12 and the
   coverage over all checks. Also "the checks' other ways to fail" (a signature
   that differs, an error listing too few units, a plain Error).
3. Same file, "the reference solution": the calendar table on both engines; every
   fixed unit over trips against SQLite on both engines (trips is in 2 files); the
   grouped trips query with node 1 or 2 of 3 stopped at every step before done
   (full tier; 2 steps in the local tier), on both engines, the same rows.
4. `test/extend/checks.test.ts`, "a check that throws something other than a
   CheckFailure fails with its message, and the next ones run" (a TypeError, a
   string, a CheckFailure, an extension's TypeError on each engine with its line,
   then a passing check) and "a failed install fails every check with the
   install's error, and runs none".
5. Same file, "expectRows passes equal rows, and shows at most 10 of the rows that
   differ", "a message is cut at 2 KB of UTF-8, saying so", "runChecks cuts a long
   message, and a long failure about rows".
6. Same file, "leaves nothing installed, whether the checks passed, failed or the
   install failed" (`lookupFunction` of both functions after each); runChecks also
   asserts it as a postcondition.
7. Type check passes; `npm run test:changed -- main` ran every test (tsconfig
   changed): 520 passed, 64.3 s; `npm run build` succeeds and writes
   `docs/tutorials/timestamp-diff/`; CI: the run above.

Broken on purpose and restored, each failing a test: the message cut, the table's
`fileRows`, restoring the Database's `fileRows`, the failure's line, SQLite's
`integer` columns.

**Gotchas.**
- node:sqlite binds every JS number as a double: in an untyped column `(e - s) /
  1000000` gives 59.999999, not 59. Declare the reference's columns `integer`.
- Node 24 imports `with { type: "text" }` as a module unless run with
  `--experimental-import-text`, silently: no text import in Node tests.
- A broken copy that fails to load fails every check, so it "passes" a test that
  only asserts its target check failed (one did: a `const` in an unbraced `if`).
  Assert that most checks still pass.
- Spark passes an extension's ExtensionError through as it is, so a check's
  failure keeps its line without looking through `cause`.
- The worktree guard refused a heredoc, `&&` chains with git, and an Edit of the
  main checkout's task file (this entry is in the scratchpad for that reason).

### Round 1: review of 3b54f65..99c0513 (2026-12-05)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47448713273 on 99c0513:
passed

Checks run here: the type check passes; `npm run build` succeeds and writes
`docs/tutorials/timestamp-diff/` (the starter and three solutions);
`npm run test:changed -- main` ran every file (tsconfig changed): 522 passed, 67 s;
`npm run lint:prose -- main` passes.

The departures from the spec (a solution per step, the shared types in
`extend/tutorial.ts`, files copied by the build instead of a text loader, `env` as
a 4th argument, microsecond columns instead of `unixepoch`) each have a reason that
holds, and the spec's "Changes during execution" records the first two that change
its design. The goal still holds: each step's checks fail on its start and pass on
its solution.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | each step's starter fails a check of its own; the solution passes all | Met, tested | `test/extend/timestamp-diff.test.ts`: "each step › n: the starter code fails one of its own checks, and passes the earlier steps'" and "n: the reference solution of the step passes every check up to it", n = 1, 2, 3 |
| 2 | one broken copy per check, each failing it; every check failed by one | Met, tested | same file, "each check fails on a solution broken the way it is about" (12 copies, the six named in the local tier; each asserts ≥ 6 checks still pass, so a copy that doesn't load can't count) and "every check is failed by at least one broken copy" (all 12 in the full tier, on CI) |
| 3 | the calendar table; fixed units vs SQLite on both engines; a node stopped | Met, tested | same file, "the reference solution" › its three tests (trips in 2 files asserted; stops at every step in the full tier) |
| 4 | a non-CheckFailure throw fails with its message, the next checks run; a failed install fails all | Met, tested | `test/extend/checks.test.ts`: "a check that throws something other than a CheckFailure…" (TypeError, string, CheckFailure, an extension's error on each engine with its line, then a pass) and "a failed install fails every check…" |
| 5 | at most 10 differing rows; a message cut at 2 KB | Met, tested | same file, "expectRows passes equal rows, and shows at most 10…", "a message is cut at 2 KB of UTF-8, saying so" (multi-byte characters too), "runChecks cuts a long message…" |
| 6 | nothing installed after a run, in all three outcomes | Met, tested | same file, "leaves nothing installed, whether the checks passed, failed or the install failed" (`lookupFunction` of both functions after each, and that they were installed during) |
| 7 | type check, tests, build, CI | Met | run here, and the CI run above |

#### Domain concepts

`extend/` is an outer ring (README), but these are its concepts:

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Check`, `CheckContext`, `CheckFailure` | added | ✓ (`checks.ts` header) | ✓ | ✓ |
| `CheckResult`, `CheckEnv`, `CheckTable` | added | ✓ | ✓ (`line` beyond the spec, with a reason) | ✓ |
| `runChecks`, `loadTables`, `expectRows`, `referenceRows`, `cutMessage` | added | ✓ | ✓, postcondition asserted (nothing left registered, one result per check) | ✓ |
| `Tutorial`, `Step`, `stepMarker`, `addStepStarter`, `stepOf` | added | ✓ (`tutorial.ts` header: the marker and the merge) | ✓; a bad step is a `RangeError` (a caller's bug, not a reader's) | ✓ |
| `TUTORIALS`, `TIMESTAMP_DIFF` and its checks | added | ✓ | ✓ | ✓ |

#### Findings

1. **Should fix**: `src/extend/tutorials/timestamp-diff/checks.ts:262`
   - **What:** the unknown-unit check tests each unit with `e.message.includes(u)`.
     "second" is found inside "millisecond" and "microsecond", so an error that
     leaves out `second` still passes. Line 261's `|| e instanceof ExtensionError`
     can never be true: `ExtensionError` extends `KostkaError`, not
     `ExecutionError`.
   - **Why:** a check must fail when what it checks breaks (AGENTS.md, Code and
     tests); dead code misleads the reader of the check.
   - **Do:** match each unit as a whole word (for example
     `new RegExp(`\\b${u}\\b`).test(e.message)`), drop the dead `instanceof`, and
     add a case to "the checks' other ways to fail" whose error lists every unit
     but `second` and is expected to fail with "which does not name second".
2. **Note**: `tools/test.ts:60`
   - **What:** `checks.test.ts` (5.5) sits above `tla-traces.test.ts` (5.6), so the
     table is no longer in order of time. `localGroups` sorts it itself, so this
     only affects reading it.
   - **Do:** swap the two lines.
3. **Note**: `README.md`, "In the onion…"
   - **What:** the README now says `extend/` may import `core/`, `api/` and the
     catalog's `SqlDb`; `test/architecture.test.ts` only checks that `extend/`
     doesn't import `ui/`. Nothing enforces the narrower list. (The gap predates
     this task; this task widened the list.)
4. **Note**: `tools/build.mjs:41`
   - **What:** the copy of the tutorial files has no test; it was checked here by
     hand. Task 04 fetches them, which will show it in the browser.
5. **Note**: `src/extend/checks.ts:166`
   - **What:** `referenceRows` takes the columns in `Object.values` order, which
     puts integer-like names (`"1"`, `"2"`) first. No check uses such an alias;
     say so in the doc comment, or read the columns' order from the statement, if a
     later tutorial needs it.

### Round 2: answers to review 1

Commit 39cf66c. CI: https://github.com/pawojcik/kostka/actions/runs/47449867564.

1. **Should fix: fixed.** The unknown-unit check in
   `src/extend/tutorials/timestamp-diff/checks.ts` now matches each unit as a whole
   word (`new RegExp(`\\b${u}\\b`)`), so "second" inside "millisecond" no longer
   counts. The `instanceof ExtensionError` test that could never be true is gone,
   and so is its import. "The checks' other ways to fail" has a new case: an
   ExecutionError that lists every unit but `second`, which must fail with
   "which does not name second". With `includes(u)` put back, that test fails.
   This was the only `includes` match on a message in the diff.
2. **Note: done.** In `SLOW_FILES`, `checks.test.ts` (5.5) now comes after
   `tla-traces.test.ts` (5.6).
3. **Note: left as it is.** An architecture test of `extend/`'s full import list is
   outside this task. The gap was there before this task.
4. **Note: left as it is.** Task 04 fetches the copied files, which checks the
   copy in the browser.
5. **Note: done.** `referenceRows`' doc comment now says to give every column a
   name of its own that is not a number.

Type check and `npm run lint:prose -- main` pass. The tests that changed pass
locally.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-05 00:25 | 24 | 219k |
| 1 | review | 2026-12-05 00:50 | 3 | 98k |
| 2 | implement | 2026-12-05 00:48 | 6 | 230k (cumulative) |
