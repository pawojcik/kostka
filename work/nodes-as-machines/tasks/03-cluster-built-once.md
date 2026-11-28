---
id: 03-cluster-built-once
status: todo
depends_on: [01-node-resources-and-threads]
origin: planned
---

# 03: The cluster is built once, and a node's frame is only the machine

## Goal

`Cluster` (`src/cluster/cluster.ts`, new) builds the nodes, the data plane and their
threads from `ClusterConfig` before any engine starts, and each engine runs on the
cluster it is given. A node's frame in the state has only the machine's fields; each
engine puts its runners in fields of its own. `ClusterConfig` describes only the
machines: the old `workers` setting is gone. Serves **G1**.

## Context

- Spec: **Design → The layers**, **Design → The cluster and its nodes** (the
  `Cluster` interface), **Failures and limits** (the error for a node that doesn't
  exist), **Compatibility** (the `workers` setting, ExecState).
- Today each engine builds its own `Node`s: `src/engines/kostka/sim.ts` and
  `src/engines/spark/sim.ts` (`new Node(...)` in their constructors), and the toy
  engine in `test/helpers/toy-engine.ts`. `EngineStart` (`src/execution/engine.ts`)
  carries only the `ClusterConfig`; `src/api/query.ts` starts the engine.
- Frames: kostka's `frameOf` spreads the worker's `state()` into the node's frame, and
  Spark's `History` frame spreads the executor's. They move to `state().workers`
  (kostka: each with its `node`) and `state().executors` (Spark: each with its `node`
  and `slots`). The workbench's Workers and Executors tabs
  (`src/ui/app/engines/kostka/workers.tsx`, `src/ui/app/engines/spark/executors.tsx`)
  read them from there, and keep showing what they show today.
- `stopNode` errors name the node ("there is no node 3; the cluster has nodes 0 to
  1"), in both engines.
- `ClusterInput`'s `workers` (`src/cluster/config.ts`) is used by about 30 tests;
  they change to `nodes`. Giving `workers` fails with an error that says to use
  `nodes` for the machines and kostka's `workersPerNode` for its workers (which task
  05 adds).
- Memory pools keep their engine names in this task; task 04 replaces them.

## Acceptance criteria

1. For both engines, every frame in `state().nodes` has exactly the node frame's
   fields (status, cores, memory, disk, bytes and the clocks) and nothing the engine
   added, at every step of a query on 2 nodes. Checked by: a test in
   `test/execution/` run against each engine in the registry.
2. The cluster is built by `Cluster` from `ClusterConfig` before the engine starts,
   and both engines' `sim.ts` take it rather than build `Node`s. Checked by: a test
   that runs the toy engine on a `Cluster` it is given (`test/execution/`), and a rule
   in `test/architecture.test.ts` that no file under `src/` outside `src/cluster/`
   calls `new Node(`.
3. kostka's `state().workers` and Spark's `state().executors` hold each runner with
   the node it is on. Checked by: tests in `test/engines/kostka/` and
   `test/engines/spark/`.
4. `stopNode(5)` on a cluster of 2 nodes fails with an error naming node 5 and the
   nodes there are, for both engines. Checked by: tests in `test/engines/`.
5. A query with `cluster: { workers: 2 }` fails with an error that names `nodes` and
   `workersPerNode`. Checked by: a test in `test/cluster/config.test.ts`.
6. The Workers and Executors tabs show the same as before. Checked by: a run in the
   browser for both engines on 2 nodes, with a node stopped.
7. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
