---
id: 05-local-tier-under-a-minute
status: in-progress
depends_on: [04-learn-tab]
origin: "adhoc: after task 04 merged, npm test took 61-69 s on the Pi in 3 runs in a row, over the one minute AGENTS.md promises (it was 49-54 s before this project)"
---

# 05: The local tier under a minute again

## Goal

`npm test` (the local tier) takes under a minute on the Raspberry Pi again. The full
tier still runs every case. This keeps the loop that every later task runs fast;
it serves no spec goal directly, but every goal's checks run through it.

## Context

- After task 04 merged, three runs of `npm test` in a row in the main checkout took
  68.9 s, 65.4 s and 61.3 s (590 tests), with about 290 MB of memory available. The
  last project's runs took 49-54 s.
- This project added `test/extend/` (`timestamp-diff.test.ts` is in `SLOW_FILES` at
  11.8 s, `extension.test.ts` at 4.8 s, `checks.test.ts` too) and slower cases in
  `test/ui/session.test.ts` and `test/architecture.test.ts`. Measure each file alone
  first (`KOSTKA_TESTS=local node --test <file>`) and find where the time went, before
  choosing a fix.
- The tools: `tools/test.ts` (`GROUPS`, `SLOW_FILES`, `localGroups`) and
  `test/helpers/tier.ts` (`pick`: which cases the local tier keeps; the full tier keeps
  all). Moving cases out of the local tier is allowed when the local tier keeps at
  least one case of each kind a test is about (for example one engine's run of each
  example query, the other engine in the full tier). Say for each moved case which
  local case still covers its rule.
- Read LEARNINGS.md on timing the Pi: state a time only from 3 runs in a row, as a
  range; at most 2 test processes at once.
- `README.md` and `AGENTS.md` state the local tier's time ("about 49 to 54 s"):
  update both to the measured range.

## Acceptance criteria

1. Three runs of `npm test` in a row, in the worktree after the change, each take
   under 60 s, and each reports 0 failed. Checked by: the runs, their last lines
   recorded in the Log.
2. `npm run test:full` runs the same cases it ran before this task: its count of
   tests is the same as on `main` before the change (CI's runs, before and after,
   compared by test count per group). Checked by: CI, with the counts in the Log.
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
