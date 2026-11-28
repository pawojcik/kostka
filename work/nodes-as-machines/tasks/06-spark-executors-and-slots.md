---
id: 06-spark-executors-and-slots
status: todo
depends_on: [04-engine-memory-managers]
origin: planned
---

# 06: Spark places executors on nodes, each with its own number of slots

## Goal

Spark's settings `executorsPerNode` (1 to 8, default 1) and `slotsPerExecutor` (1 to
64, default: the node's cores) place executors in turn on the nodes (executor *e* on
node `e % nodes`), each with one thread per slot and a memory share of `node memory /
executors on the node`; a task's share is its executor's divided by its slots. The
default shuffle partitions are the number of slots. Stopping a node loses every
executor on it. Serves **G2** (and the Spark part of **G4**).

## Context

- Spec: **Design → Placement and memory, in each engine** (the Spark bullet and
  "Memory managers"), **Failures and limits**, **Workbench and docs** (Options).
- Today `src/engines/spark/sim.ts` makes one `Executor` per node with `cluster.cores`
  slots and a share of `capacity / cores`; the driver gets `executors: cluster.nodes,
  slots: cluster.cores`. `sparkPartitions(settings, q.cluster.nodes, q.cluster.cores)`
  in `src/engines/spark/engine.ts` sets the default partitions. Settings are checked
  in `sparkSettings`. `TaskMemory`'s advice says "memory / cores".
- Executor ids and node ids differ from now on: a shuffle file's location names its
  executor and that executor's node.
- The workbench's Options get "Executors per node" and "Slots per executor" for
  Spark. The Spark tutorial's "Two cores per node" step is rewritten for slots
  (`src/ui/app/tutorial.tsx`).

## Acceptance criteria

1. Spark with `executorsPerNode: 2` and `slotsPerExecutor: 3` on 2 nodes of 2 cores
   has 4 executors with 3 slots each, and its default shuffle partitions are 12; with
   the defaults on 2 nodes of 4 cores it has 2 executors of 4 slots. Results equal
   SQLite's. Checked by: a test in `test/engines/spark/`, and the configurations
   added to `test/api/sql-vs-sqlite.test.ts`.
2. Stopping a node with 2 Spark executors on it gives the driver an `ExecutorLost`
   for each, and the query returns the same rows as without the failure, when the
   node is stopped at any of many steps. Checked by: a recovery test in
   `test/engines/spark/`.
3. On a node of 4 MB with 2 executors of 4 slots, a task may hold at most 0.5 MB:
   more fails with `OutOfMemoryError` whose advice names executors and slots, not
   cores. Checked by: a test in `test/engines/spark/`.
4. With 6 slots on a node of 2 cores, tasks wait for a core (`wait:cpu` segments),
   and the query's result is unchanged. Checked by: a test in `test/engines/spark/`.
5. `executorsPerNode` outside 1 to 8 or `slotsPerExecutor` outside 1 to 64, or not
   integers, fail with an error that says the range. Checked by: a test in
   `test/engines/spark/`.
6. The Options show Executors per node and Slots per executor for Spark, and the
   tutorial's slots steps work as written. Checked by: a run in the browser, going
   through the Spark tutorial.
7. `README.md`'s Spark section describes the two settings and the memory shares.
   Checked by: reading it.
8. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
