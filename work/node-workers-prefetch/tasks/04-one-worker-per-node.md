---
id: 04-one-worker-per-node
status: todo
depends_on: [03-model-cores-and-prefetch]
origin: planned
---

# 04: One worker per node runs a split per core, with one memory manager and cache

## Goal

kostka runs one worker on each node; it runs up to `cores` splits at once, one per
core thread, sharing one memory manager (the whole node's memory) and one cache of
hash tables. `workersPerNode` is gone. Serves G2.

## Context

- Spec: "The worker: one per node, a split per core", "Failures and limits",
  "Compatibility", "Workbench and docs".
- Code: `src/engines/kostka/sim.ts` (placement, `threadOf`, `workersPerNode`, the
  memory share), `src/engines/kostka/worker/worker.ts` (`WorkerNode`: queue, `next()`,
  running one split), `worker/memory.ts` (`WorkerMemory`, `SpillSink`),
  `src/engines/kostka/engine.ts` (`kostkaSettings`, `MAX_WORKERS_PER_NODE`),
  `src/cluster/thread.ts`, `src/ui/app/store.ts`, `src/ui/app/query.tsx`, the
  kostka views in `src/ui/app/engines/kostka/`, `test/helpers/sql-cases.ts`,
  `test/api/sql-vs-sqlite.test.ts`, the recovery tests.
- The coordinator's queue limit is not changed here (task 05): the simulation still
  gives it `queueDepth: 2` per pipeline. With 1 core per node, runs keep their shape.
- A hash table two running splits need is built once: the second waits for it or uses
  it. Each running split has its own `SpillSink`; a split whose state doesn't fit
  fails alone.
- Ids: worker *n* is on node *n*. Tests that relied on 2 workers per node to make
  worker and node ids differ use 2 cores per node, so thread and worker ids differ.
  Update `AGENTS.md`'s "2 runners per node" in Code and tests.
- Times change with concurrency only on multi-core nodes; if the golden fixture
  (`test/api/golden.test.ts`) changes, check only times changed and record it again.
- The workbench: the Workers view shows one worker per node with its running splits
  (one per core) and its queued ones. Check it in headless Chromium (load data on the
  Tables tab first).
- `README.md`: the kostka engine sections (workers, memory share, the flow) and
  anything naming `workersPerNode`. The model already describes this (task 03).

## Acceptance criteria

1. `grep -rn workersPerNode src test README.md AGENTS.md` finds nothing, and kostka's
   unknown-setting error lists shufflePartitions, joinStrategy and runtimeFilters
   only. Checked by: the grep, and a test in `test/engines/kostka/engine.test.ts`.
2. On 2 nodes with 2 cores each, two splits run at the same time on one worker, each
   on its own thread. Checked by: a test on the timeline's units in
   `test/engines/kostka/execution.test.ts`.
3. On 1 node with 2 cores, a broadcast join builds its hash table once, though two
   probe splits run at the same time. Checked by: a test on the worker's cache and the
   build's metrics.
4. On a node with 2 cores, one running split's `OutOfMemoryError` for state fails
   only that split; a worker's memory share is the node's whole memory. Checked by:
   tests in `test/engines/kostka/worker/`.
5. Every `sql-vs-sqlite` configuration and the recovery tests (a node stopped at many
   steps) give SQLite's rows with 2 cores per node. Checked by: the full tier on CI.
6. The Workers view shows each worker's running splits by core; checked in headless
   Chromium, in the Log.
7. The type check and `npm test` pass; CI passed on the last commit (the full tier and
   `npm run tla`, traces included, with only task 03's `KNOWN_TRACES`).

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
