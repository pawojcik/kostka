---
id: 04-range-join-tutorial
status: in-progress
depends_on: [02-join-strategies]
origin: planned
---

# 04: The tutorial "A range join", and tables a tutorial brings

## Goal

The Learn tab has the tutorial "A range join", in three steps, in which the reader
writes the join strategy `range_join`. It ends with range joins using a sorted index
on kostka's engine, the same rows as the nested loop, in a fraction of its simulated
time, and the nested loop kept where the estimates say the index doesn't pay. A
tutorial can bring example tables, which "Try it in a query" creates. Serves G4 and
G5.

## Context

- Spec: "The tutorials" (`exampleTables`, the second tutorial, its three steps, its
  example), "Workbench and docs".
- The existing tutorial `src/extend/tutorials/timestamp-diff/` and its tests are the
  model (see task 03's Context for what they check; this task doesn't depend on 03,
  and "Skip files" may not exist yet).
- `exampleTables` on `Tutorial` (`src/extend/tutorial.ts`) has the shape of
  `CheckTable`. "Try it in a query" (`tryIt` in `src/ui/app/learn.tsx`) creates each
  missing one in the engine's Database through the Session (an existing Session
  method, such as `createTable` and a write of rows, if one fits; else a new one,
  tested in `test/ui/session.test.ts`). The example opens on kostka's engine.
- The example table: the 15-minute slots of January 2024 (2,976 rows: a start, a
  stop and a label), joined with `trips` on `pickup_time >= start AND pickup_time <
  stop`, or names `start`/`stop` replaced if they are keywords.
- Step 3's cost formula uses the constants task 02 states for `IndexedProbeOp`
  (`core/cost.ts`); the instructions give it so the reader can compute it.
- A join of the whole trips table with the slots in a test may be slow on the Pi:
  measure, and use a sample of the trips in the local tier if needed (say which in
  the test).
- `README.md`: the tutorials' list, and `exampleTables`.

## Acceptance criteria

1. Each step's reference solution passes its own checks and every earlier step's,
   and each step's starter fails at least one of the step's checks. Checked by:
   `test/extend/`.
2. Each check fails on a copy of the reference solution broken the way the check is
   about (for example: an exclusive bound treated as inclusive, no walk back over
   overlapping intervals, rows with a null bound kept, the index used when the
   probe side is tiny), and that copy loads and passes every other check of its
   step. Checked by: `test/extend/`, all copies in the full tier.
3. The checks compare rows with SQLite for inner and left joins, overlapping
   intervals, null bounds, and inclusive and exclusive bounds, and step 2's checks
   compare the candidates and the simulated time with the nested loop's. Checked
   by: reading `checks.ts`, and criterion 2.
4. With the reference solution, the example join of trips and slots gives the same
   rows as without it, in under a fifth of the nested loop's simulated time under
   `cpu: "model"`. Checked by: a test in `test/extend/` (on a sample of the trips in
   the local tier if the whole table is slow; the test says which).
5. "Try it in a query" creates a tutorial's example tables when they are missing,
   and leaves an existing table of that name as it is. Checked by: a test of the
   Learn tab's logic or the Session, with each branch.
6. The tutorial's checks pass on its reference solution with no other extension
   installed, it opens with no other tutorial passed, and its examples run after
   "Try it" in a workbench where only the taxi tables were loaded. Checked by: a
   test, and a browser check in the Log.
7. In the workbench, after "Try it", the operator view of the example query shows
   `IndexedProbe(range_join, inner)`. Checked by: a browser check in the Log.
8. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
