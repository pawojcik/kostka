---
id: 03-skip-files-tutorial
status: approved
depends_on: [01-rules-api]
origin: planned
---

# 03: The tutorial "Skip files: predicates the statistics can use"

## Goal

The Learn tab has the tutorial "Skip files: predicates the statistics can use", in
three steps, in which the reader writes the rule `pruning_ranges`. It ends with
`date_trunc(...) = ...`, `to_date(...) = ...` and `LIKE 'prefix%'` filters skipping
files, with the same rows as without the rule. It stands alone. Serves G3 and G5.

## Context

- Spec: "The tutorials" (the first one, its three steps), "Workbench and docs".
- The existing tutorial `src/extend/tutorials/timestamp-diff/` is the model: its
  files, `checks.ts`, and its tests in `test/extend/timestamp-diff.test.ts` (each
  step's starter fails, each reference solution passes, each check fails on a
  broken copy; `pick` keeps a subset of the broken copies in the local tier). Step 1
  explains the API it uses with a small example, in the instruction format of
  `src/ui/app/instructions.ts` (headings, lists, code blocks, inline code).
- Check tables (`CheckTable`) can be split into several files (`fileRows`), so a
  check can see files skipped: give the tables columns in sorted order across files.
  A check reads which files a scan kept from the optimized plan (`Scan.info.files`
  against `snapshotFiles`).
- File pruning (`sql/optimizer/file-pruning.ts`) understands `c op L` with min/max:
  the ranges must have that form. `date_trunc` takes year, quarter, month, week, day,
  hour, minute, second (`TRUNC_UNITS` in `core/functions/scalar.ts`); `LIKE` has no
  escape character; strings compare by code point (`compareStrings` in
  `core/types.ts`).
- The taxi trips are 100,000 rows in pickup order, 13 files of 8,192 rows
  (`DEFAULT_FILE_ROWS`). Loading them in a test is slow on the Pi: measure, and keep
  that test in the full tier if it is over 2 s, with a smaller table in the local
  tier (LEARNINGS.md: the smallest data that still reaches the rule).
- Register the tutorial in `src/extend/tutorials/index.ts`; `npm run build` copies
  its files to `docs/tutorials/<id>/`.
- `README.md`: the tutorials' list.

## Acceptance criteria

1. Each step's reference solution passes its own checks and every earlier step's,
   and each step's starter (the reader's code as it is when the step opens) fails
   at least one of the step's checks. Checked by: `test/extend/`.
2. Each check fails on a copy of the reference solution broken the way the check is
   about (for example: no fixpoint guard, the upper bound of a prefix not
   increased, `=` on an unaligned literal given a range that keeps rows, a range
   added inside `OR`), and that copy loads and passes every other check of its step.
   Checked by: `test/extend/`, all copies in the full tier.
3. The checks compare every query's rows with SQLite, with the rule and without
   it, on both engines, and assert which files the scan keeps. Checked by: reading
   `checks.ts`, and criterion 2.
4. With the reference solution installed, `date_trunc('day', pickup_time) =
   date '2024-01-15'` on the taxi trips reads at most 2 of their files, without it
   all of them, with the same rows. Checked by: a test in `test/extend/` (full tier
   if over 2 s).
5. The tutorial's checks pass on its reference solution with no other extension
   installed, and it opens in the Learn tab with no other tutorial passed. Checked
   by: a test.
6. Each step's example query runs on the taxi tables after "Try it in a query", and
   in the workbench the query tab lists `pruning_ranges` among the rules and the plan
   steps show its rewrite. Checked by: a test that runs every example, and a browser
   check in the Log.
7. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

### Round 1: implementation (2026-12-06)

Commits `dc12353` (the tutorial) and `3441da9` (tests of the checks' messages, a
file of only nulls, the run without the rule, step 1's example), on
`task/intermediate-tutorials/03-skip-files-tutorial`. CI of `dc12353` passed
(https://github.com/pawojcik/kostka/actions/runs/47596029495); CI of `3441da9`:
https://github.com/pawojcik/kostka/actions/runs/47596778116.

What was built: `src/extend/tutorials/pruning-ranges/` (`tutorial.ts`, `starter.ts`
with `unitAround` written, `solution-1.ts`, `solution-2.ts`, `solution.ts`,
`checks.ts`), registered second in `tutorials/index.ts`; `extend/api.ts` also
exports the types an extension names (`Expr`, `ColumnRef`, `PlanNode`, `Value`,
`DataType`); the Learn tab's "finished" note and header say "your code" and "its
functions and rules", not "your function"; README (the tutorial, the local tier's
picks, the types); `tools/test.ts` SLOW_FILES (6.9 s, three runs alone: 6.92, 6.92,
6.92 s).

Assumptions checked:

- `date_trunc(...) = date 'X'` arrives as `date_trunc(...) = Cast(implicit,
  timestamp)[Literal date]`; `ts >= date 'X'` keeps that Cast too, so file pruning
  (which wants a Literal) can't read it: the rule builds its ranges with literals of
  the column's own type. A null literal arrives as a typed Literal (`= null`, `like
  null`, `cast(null as date)`).
- For a simple query the analyzed plan already has the Filter on the Scan, so a rule
  registered before `filter_pushdown` still works on the checks' queries: that is
  the broken copy of the "registered" check.
- The spec's `exampleTables` is not needed here (the examples use the taxi tables);
  it is task 04's.
- A check reads the optimizer's rule names from a compile's `timings`, so
  `checks.ts` does not import `sql/optimizer/rules.ts` into the page's bundle (it
  does import `sql/plan.ts`'s `Scan`, which the page has already through
  `extend/api.ts`).

Design: where a conjunct keeps no row (an `=` with a literal that is not the start
of a unit, a comparison with null), the rule adds `c = NULL`: file pruning skips
every file for a comparison with null (`skipCompare`), while per-conjunct pruning
can't tell an empty range `c >= L AND c < L` from a real one. Checks run each case
with the rule and without it (the compile's rule names but `pruning_ranges`) on both
engines against SQLite (LIKE written as GLOB there, since SQLite's LIKE ignores
ASCII case), and compare the scan's kept files with those whose min/max can hold a
value of the case's range.

Criteria:

1. `test/extend/pruning-ranges.test.ts`, "each step": every step's starter fails one
   of its own checks and passes the earlier ones; every step's solution passes every
   check up to it (full tier; the local tier runs step 1's starter).
2. "each check fails on a solution broken the way it is about, and only that check":
   13 copies, one per check (asserted), each failing its check while every other
   check of its step passes; six of them also match the check's message (files kept
   as a range, as none, as all; rows; the rules' order). Ran all of them in the full
   tier here: 28/28 passed. "No fixpoint guard" can't pass the other checks (every
   query then fails at 100 passes), so its copy is the separate test "a rule with no
   fixpoint guard fails the fixpoint check with kostka's error, after loading"
   (full tier); the fixpoint check's copy in the table is a guard that skips any
   filter with several conjuncts. Criterion wording unchanged.
3. `checks.ts` `expectCases`: each case on kostka and spark, with the rule and
   without it, rows against SQLite, kept files asserted (`expectFiles`). The test "a
   case's rows without the rule are compared with SQLite too" makes the run without
   the rule the one that fails.
4. "on the NYC taxi trips, …" (full tier, about 9 s with the load): 1 or 2 of 13
   files with the rule, 13 without, same rows.
5. The solution tests assert `allRules()` is the built-ins before and after; "the
   tutorial opens on the Learn tab at step 1 with no other tutorial passed"
   (learn-state, with timestamp_diff begun). Browser: the Learn tab lists both
   tutorials; Run checks on step 3 with the solution, in the check worker
   (sqlite-wasm): "13 of 13 checks passed".
6. "each step's example query runs over a few taxi trips …": each example on both
   engines, with a `pruning_ranges` plan step and files of trips skipped; the loop
   asserts it reached all three. Browser (headless Chromium over CDP, `npm run
   build`, `docs/` served): after Try it in a query, the query tab's rules are
   filter_pushdown, pruning_ranges ("from your extension pruning-ranges", checked),
   file_pruning, join_reorder, projection_pushdown, topn; Compile shows the stage
   "pruning_ranges ✓" and the optimized plan `Filter ((date_trunc('week',
   pickup_time#1) >= DATE '2024-01-22') AND (pickup_time#1 >= TIMESTAMP '2024-01-22
   00:00:00'))` over `Scan trips@v0 files 5/13`.
7. Type check passes; `npm run test:changed -- main` 691/691; `npm run build`
   succeeds; lint:prose passes; CI as above.

Gotchas:

- A full run of the checks takes about 5 s on the Pi (around 35 cases, each with
  four query runs); the first version (47 cases, 16 files a table) took 9 s. The cost
  is per query (compile about 10 ms, run 40-90 ms), so cases and files are what to
  cut; `cpu: "model"` or one node changes little.
- The worktree guard refused a Python heredoc holding a JavaScript template
  (`${n}`), and the Edit tool refuses the task file in the main checkout: this Log
  is in the scratchpad.

### Round 1: review of dc12353..3441da9 (2026-12-06)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47596778116 on 3441da9:
passed (its log shows the full tier's "no fixpoint guard" and NYC taxi tests ran).

Ran in the worktree: the type check passes; `npm run build` succeeds;
`npm run lint:prose -- main` passes; `npm run test:changed -- main` 691/691.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | each step's solution passes, starter fails | Met, tested | `test/extend/pruning-ranges.test.ts`: "each step" (starters in every tier for step 1, all in the full tier) |
| 2 | each check fails on its broken copy, only it | Met, tested | "each check fails on a solution broken the way it is about, and only that check" (13 copies, one per check, asserted); "a rule with no fixpoint guard fails the fixpoint check…" |
| 3 | rows vs SQLite with and without the rule, both engines, files asserted | Met, tested | `checks.ts` `expectCases` and `expectFiles`; "a case's rows without the rule are compared with SQLite too"; "the checks' cases" |
| 4 | taxi day reads at most 2 of 13 files, same rows | Met, tested | "on the NYC taxi trips, …" (full tier, passed on CI) |
| 5 | no other extension needed; opens with no other tutorial passed | Met, tested | `allRules()` asserted before and after each solution run; "the tutorial opens on the Learn tab at step 1 …" |
| 6 | examples run; the query tab lists the rule, plan steps show it | Met, tested and in the browser | "each step's example query runs over a few taxi trips …" (loop asserts all three); the implementor's CDP check in the Log |
| 7 | type check, tests, build, CI | Met | above |

The criteria were not reworded. "No fixpoint guard" can't pass the step's other
checks (every query fails at 100 passes), so it has a test of its own that shows the
copy loads ("registered" passes) and fails the fixpoint check with kostka's error;
the table's fixpoint copy is a guard that skips multi-conjunct filters. That keeps
the criterion's intent.

Checked by hand against the code: the five comparisons of step 3 are each exact
for aligned and unaligned literals; `unitAround` matches `truncDays` and
`TIME_STEP` in `core/functions/scalar.ts` (a date truncated below a day stays the
same); LIKE's `_` is one code point (`likeRegex` uses the `u` flag), so the
code-point prefix is right; `c = NULL` makes `skipCompare` skip every file, and the
rule's next pass finds nothing to add for it.

#### Domain concepts

None added or changed in a domain layer: the tutorial is data and reader code under
`extend/tutorials/`; `extend/api.ts` only re-exports types, which the README names.

#### Findings

1. **Note**: `src/extend/tutorials/pruning-ranges/solution.ts:121`
   - **What:** a prefix that ends in U+D7FF gets the upper bound U+D800, a lone
     surrogate. `compareStrings` sorts every surrogate unit above U+E000..U+FFFF,
     so the range also holds strings that start with U+E000..U+FFFF there.
   - **Why:** this only keeps more files than it needs to: the conjunct stays, so
     the rows can't change. No check reaches it.
   - **Do:** nothing needed. If you like, step 2's instructions could say that
     increasing U+D7FF jumps over the surrogates (to U+E000).

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-06 02:34 | 39 | 323k |
| 1 | review | 2026-12-06 03:13 | 4 | 103k |
