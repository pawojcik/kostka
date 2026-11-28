---
id: 05-kostka-workers-per-node
status: todo
depends_on: [04-engine-memory-managers]
origin: planned
---

# 05: kostka places several workers on a node

## Goal

kostka's setting `workersPerNode` (1 to 8, default 1) places workers `W0`, `W1`, …
in turn on the nodes (worker *w* on node `w % nodes`), each with its own thread and a
memory share of `node memory / workers on the node`. The planner plans one partition
per worker. Stopping a node takes every worker on it. Serves **G2** (and the kostka
part of **G4**).

## Context

- Spec: **Design → Placement and memory, in each engine** (the kostka bullet and
  "Memory managers"), **Design → Reads** (a block on the same node is a local read),
  **Failures and limits**, **Workbench and docs** (Options).
- Today `src/engines/kostka/sim.ts` makes one `WorkerNode` per node with the node's
  id, and `split()` maps a step's worker to its node one to one. The planner gets
  `workers: q.cluster.nodes` (`src/engines/kostka/engine.ts`); the coordinator gets
  `workers: cluster.nodes`. Settings are checked in `kostkaSettings`.
- Worker ids and node ids differ from now on: the step's `node` is the worker's node,
  messages name the worker.
- A worker reading a piece another worker on the same node holds reads it locally:
  no network bytes.
- The workbench's Options get "Workers per node" for kostka (`src/ui/app/`, where
  the engine's settings are shown).

## Acceptance criteria

1. kostka with `workersPerNode: 3` on 2 nodes has 6 workers, on nodes 0, 1, 0, 1, 0,
   1, and plans 6 partitions; its result equals SQLite's. Checked by: a test in
   `test/engines/kostka/`, and the configuration added to
   `test/api/sql-vs-sqlite.test.ts`.
2. Stopping a node with 2 kostka workers on it gives the coordinator a `WorkerGone`
   for each, and the query returns the same rows as without the failure, when the
   node is stopped at any of many steps. Checked by: a recovery test in
   `test/engines/kostka/`.
3. 2 kostka workers on a node of 4 MB may hold at most 2 MB each: state of 3 MB on
   one fails with `OutOfMemoryError` naming the share. Checked by: a test in
   `test/engines/kostka/`.
4. With `workersPerNode: 2` on 1 node, pieces read between the two workers move no
   network bytes. Checked by: a test in `test/engines/kostka/`.
5. `workersPerNode` outside 1 to 8, or not an integer, fails with an error that says
   the range. Checked by: a test in `test/engines/kostka/`.
6. The Options show Workers per node for kostka, and a query run with 2 on 2 nodes
   shows 4 workers in the Workers tab and 2 lanes per node on the timeline. Checked
   by: a run in the browser.
7. `README.md`'s kostka section describes `workersPerNode` and the memory share.
   Checked by: reading it.
8. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
