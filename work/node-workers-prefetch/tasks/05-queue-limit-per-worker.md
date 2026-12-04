---
id: 05-queue-limit-per-worker
status: todo
depends_on: [04-one-worker-per-node, 11-prose-line-width-check]
origin: planned
---

# 05: The coordinator gives a worker at most 2 × cores splits, across pipelines

## Goal

The coordinator's queue limit is per worker across all pipelines, `2 × cores` (one
running and one next per core), and both sides assert it. The protocol's commands and
events are unchanged. Serves G3.

## Context

- Spec: "The coordinator: 2 × cores splits per worker", "Failures and limits".
- Code: `Coordinator.fill` and `queuedOn` in
  `src/engines/kostka/coordinator/coordinator.ts` (`settings.queueDepth`), `sim.ts`
  (`queueDepth: 2`), the worker's `AddSplits` handling, `trace.ts` (`queueDepth`).
- Room is given to ready pipelines in the order they became ready (spec non-goal:
  no new priority).
- The model already has this limit (task 03): the traces that task 03 put in
  `KNOWN_TRACES` for the per-pipeline queue should now be accepted; remove them from
  `KNOWN_TRACES` and `KNOWN.md` if they are. If they are still rejected for another
  reason, say why in the Log (task 07 finishes trace validation).
- Step counts and times change: the golden fixture is recorded again after checking.
- `README.md`: Assignment and the `AddSplits` row (no more "k = 2 per pipeline").

## Acceptance criteria

1. No worker ever has more than `2 × cores` splits queued or running, across
   pipelines, at any step: the worker asserts it on `AddSplits`, the coordinator before
   sending it. Checked by: a test that runs TPC-DS X1 at scale 0.01 on 2 nodes with 2
   cores and checks every step's state, and a unit test where a third pipeline
   becomes ready while the worker is full.
2. A test that gives a worker one split too many fails the worker's assertion.
   Checked by: a test in `test/engines/kostka/worker/`.
3. Every `sql-vs-sqlite` configuration and the recovery tests give SQLite's rows.
   Checked by: the full tier on CI.
4. `KNOWN_TRACES` has no entry for the per-pipeline queue. Checked by:
   `npm run tla -- --traces` on CI.
5. The type check and `npm test` pass; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
