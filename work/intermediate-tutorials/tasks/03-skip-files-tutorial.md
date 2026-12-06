---
id: 03-skip-files-tutorial
status: in-progress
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

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
