---
id: 02-fix-limit-bug
status: todo
depends_on: [01-ci-matrix-and-tla-tiers, 10-local-tier-under-a-minute]
origin: planned
---

# 02: A Limit no longer skips a split that recovery put back to run again

## Goal

The known bug in `tla/KNOWN.md` is fixed in the code and the model: a `Limit` query
whose node stops between `SplitDone`s gives the right rows instead of getting stuck,
and `MCLimit` checks every property, `Terminates` included. Serves G1.

## Context

- Spec: "The model first" (the `Limit` bug bullet).
- `tla/KNOWN.md`: the counterexample step by step, the code it concerns, and two
  candidate fixes (skip only splits that never ran, attempt 0; or leave the outputs of
  skipped splits out of a reader's splits). Choose the one that keeps `EnoughRows`
  and lets `MCLimit` pass with `Terminates`; say why in the Log.
- Code: `Coordinator.enough`, `Coordinator.makeSplits`, `Coordinator.recover` in
  `src/engines/kostka/coordinator/coordinator.ts`. Model: the `Enough` step in
  `tla/KostkaProtocol.tla`; `tla/MCLimit.cfg`, `MCLimitSafety`, `MCLimitLive`;
  `KNOWN` in `tools/tla.mjs`.
- Removing the bug may show other violations it hid (`KNOWN.md` says so). Fix each one
  in the code and the model, with a test, and list it in the Log; if one is large
  enough to be its own task, say so in the Log and stop.
- The fix changes the coordinator, so the model changes in the same change, and the
  traces must still be accepted.

## Acceptance criteria

1. On the simulation, the case of `KNOWN.md` (a scan of 3 files into a `Limit` whose
   gather has enough at 2 files' rows, the result pipeline reading it whole; 2
   nodes; the node of the third file's worker stopped after the second split's
   `SplitDone` is sent and before it is taken) gives SQLite's rows. Checked by: a
   recovery test in `test/engines/kostka/` that fails on today's code with "the query
   is stuck" (run it before the fix, in the Log).
2. `MCLimit` checks `ReleasedNotNeeded`, `EnoughRows` and `Terminates` with a stop
   and passes; `MCLimitSafety` is gone (`.tla` and `.cfg`). Checked by:
   `npm run tla -- MCLimit` on the Pi.
3. `tla/KNOWN.md` lists no bug, and `KNOWN` in `tools/tla.mjs` is empty. Checked by:
   the files, and `npm run tla` passes.
4. A mutation that brings the bug back (the old `enough`) fails `MCLimit` with the
   property the bug broke. Checked by: `npm run tla -- --mutations`.
5. Every trace is still accepted. Checked by: `npm run tla -- --traces` (CI).
6. The type check and `npm test` pass; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
