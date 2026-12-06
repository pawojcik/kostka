---
id: 05-local-tier-under-a-minute
status: in-progress
depends_on: [04-range-join-tutorial]
origin: "adhoc: after task 03 merged, npm test took 75.9, 59.8 and 59.3 s on the Pi in 3 runs in a row (691 tests), over the one minute AGENTS.md promises (47-51 s before this project); task 04 adds more"
---

# 05: The local tier under a minute again

## Goal

`npm test` (the local tier) takes under a minute on the Raspberry Pi again, with the
full tier still running every case. It serves no spec goal directly; it keeps the
loop every later task runs fast.

## Context

- After task 03 merged, three runs of `npm test` in a row in the main checkout took
  75.9 s, 59.8 s and 59.3 s (691 tests). Before this project: 47-51 s (583 tests).
- This project added, among others: `test/sql/rules.test.ts`,
  `test/extend/rules.test.ts` (in `SLOW_FILES`, 2.5 s), `test/extend/expr-plan.test.ts`,
  `test/engines/kostka/` tests of join strategies and `IndexedProbeOp`, the "Skip
  files" tutorial's tests (6.9 s locally, in `SLOW_FILES`), and task 04's range join
  tutorial tests (`test/extend/range-join.test.ts`, about 16 s locally; its reviewer
  saw a local run of 80 s). Measure each file alone first
  (`KOSTKA_TESTS=local node --test <file>`) and find where the time went, before
  choosing a fix.
- The tools: `tools/test.ts` (`GROUPS`, `SLOW_FILES`, `localGroups`) and
  `test/helpers/tier.ts` (`pick`). Moving cases out of the local tier is allowed when
  the local tier keeps at least one case of each kind a test is about. Say for each
  moved case which local case still covers its rule.
- LEARNINGS.md on timing the Pi: state a time only from 3 runs in a row, as a range;
  at most 2 test processes at once. A tutorial's checks cost per query (compile and
  run), so fewer queries and files help more than smaller tables.
- `README.md` and `AGENTS.md` state the local tier's time ("about 47 to 51 s"):
  update both to the measured range.

## Acceptance criteria

1. Three runs of `npm test` in a row, in the worktree after the change, each take
   under 60 s, and each reports 0 failed. Checked by: the runs, their last lines
   recorded in the Log, with the memory available before each.
2. `npm run test:full` runs the same cases it ran before this task: CI's test
   counts per group are the same before and after. Checked by: CI, with the counts
   in the Log.
3. Every case moved out of the local tier names, in the Log, the local case that
   still checks its rule. Checked by: the review.
4. `SLOW_FILES` holds each file over 2 s with a time measured alone after the change.
   Checked by: the Log's measurements.
5. `README.md` and `AGENTS.md` state the new range. Checked by: grep for the old
   range finds nothing.
6. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
