---
id: 06-prefetch
status: todo
depends_on: [05-queue-limit-per-worker]
origin: planned
---

# 06: A worker prefetches its next splits' input while its running splits compute

## Goal

A queued split's input (a data file's rows, or pieces from other nodes) is read while
other splits run: into memory if there is room, else to the node's disk; it spills
first when memory is needed, and a prefetch never fails the query. A split that
starts pays only the IO that is left. Serves G4.

## Context

- Spec: "Prefetch" (all of it), "Failures and limits", "Workbench and docs".
- Code: `worker/worker.ts` (what a split reads when it opens: files, pieces, build
  sides read whole, the cache), `worker/memory.ts` (`hold`, `makeRoom`, a new
  `HoldKind` `prefetch` that spills before pieces, and a hold that may be refused
  instead of throwing `OutOfDiskError`), `physical/context.ts` (`HoldKind`),
  `unit-context.ts` and `sim.ts` (how a unit's segments and the node's network,
  storage and disk are charged; a new segment kind `prefetch` on the worker's
  timeline), `src/execution/engine.ts` (`SegmentKind`), the kostka views.
- Read first how a unit's IO is timed and how the node's resources are shared
  between threads; say in the Log how prefetch IO is scheduled (it overlaps a running
  split's CPU, and contends with other IO on the node), before writing it.
- Failures: a prefetched piece whose node stops stays usable; a piece not yet
  prefetched fails the split with `SplitFailed` lost. Prefetched blocks are freed when
  the split ends, fails, or goes back to pending.
- The model (task 03) already allows both outcomes of a read after a stop.
- Times change: the golden fixture is recorded again after checking only times
  changed.
- The workbench: the Workers view shows each queued split's prefetch (reading, in
  memory, on disk, dropped), and the timeline shows prefetch segments. Check in
  headless Chromium.
- `README.md`: the worker, the memory manager, the timeline's segment kinds.

## Acceptance criteria

1. With the cost model, on 2 nodes, a queued split's prefetch segment overlaps in time
   with another split's CPU on the same worker, and the split, when it starts, has no
   storage or network read for its prefetched input. Checked by: a test on the
   timeline in `test/engines/kostka/execution.test.ts`.
2. With memory too small for the next split's input, its prefetch goes to the node's
   disk and the split reads it from there (a disk read segment); with disk too small
   too, the prefetch is dropped and the split reads its input when it starts. Both give
   the same rows. Checked by: tests in `test/engines/kostka/worker/`.
3. A running split's state that needs memory pushes prefetched blocks to disk before
   pieces. Checked by: a unit test of `WorkerMemory`.
4. A piece prefetched before its node stops lets its split finish; a piece not yet
   prefetched fails it with `SplitFailed` lost and it runs again. Both give the same
   rows. Checked by: recovery tests in `test/engines/kostka/`.
5. Every `sql-vs-sqlite` configuration and the recovery tests give SQLite's rows.
   Checked by: the full tier on CI.
6. The Workers view and the timeline show prefetch; checked in headless Chromium, in
   the Log.
7. The type check and `npm test` pass; CI passed on the last commit, `npm run tla`
   included.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
