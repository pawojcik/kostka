---
id: 01-node-resources-and-threads
status: in-progress
depends_on: []
origin: planned
---

# 01: A node's cores, network and disk as separate resources, used by threads

## Goal

A node has three kinds of resources that are booked separately: its cores (capacity
`cores`), its network in and network out (capacity 1 each), and its disk (capacity
1). Units of work run on **threads**, not on cores: a thread runs one unit at a time
on its own clock, and its unit waits for a core only for CPU work, for the network
only for network transfers, and for the disk only for disk IO. Table reads go over
the network. Serves **G3**.

Placement stays as it is today in this task: kostka starts one thread per worker
(one worker per node), Spark one thread per slot (as many slots as the node's
cores). Only the time model changes.

## Context

- Spec: **Design → The cluster and its nodes** (the resource table, the first
  sequence diagram, the paragraph on booking), **Failures and limits**,
  **Compatibility** (times change; what stays true), **Workbench and docs** (the
  timeline bullet).
- Leave transfers between nodes booking only the reader's network in for now: task
  02 books the sender's end. Leave memory and blocks as they are (task 04).
- Start from `src/cluster/node.ts` (`IoChannel`, `Node`, `Unit`), `src/cluster/loop.ts`
  (`Runnable` names a `node` and a `core`; `peek` reads the core's clock),
  `src/cluster/config.ts` (`ioCost`, `IO_PROFILES`), and the adapters that use them:
  `src/engines/kostka/unit-context.ts` (`RunContext`), `src/engines/kostka/sim.ts`
  (`begin(0, start)`), `src/engines/spark/sim.ts` (`SimTaskClock`, `n.begin(slot,
  start)`), `src/engines/spark/executor/ports.ts` (`TaskClock`), and
  `test/helpers/toy-engine.ts`.
- `UnitFrame` (`src/execution/engine.ts`) names a `core`; it names a `thread`
  instead: the engine's lane on its node. The timeline (`src/ui/app/timeline.tsx`)
  draws a lane per thread, named by the engine's views (`src/ui/app/engines/views.ts`
  gets a way to name a thread), and hatches waits by what they waited for.
- Generalize `IoChannel` into one booking structure with a capacity, rather than
  writing a second one for cores.

## Acceptance criteria

1. On a node with 2 cores and 6 threads, no more than 2 units do CPU work at any
   moment, and a unit that found both cores busy has a `wait:cpu` segment. Checked
   by: a unit test of `Node` and `Thread` in `test/cluster/`, with no engine.
2. On one node, a unit's network read and another unit's disk write at the same time
   don't wait for each other; two network reads at the same time do, the second with
   a `wait:network` segment. Checked by: a unit test in `test/cluster/`.
3. A unit holds no core while it waits for or does network or disk IO: on a node with
   1 core, one thread's CPU work runs during another thread's network read. Checked
   by: a unit test in `test/cluster/`.
4. A table read is counted in the node's `network_in` bytes, booked on its network
   in, and priced by the slower of the profile's storage and network bandwidth (and
   the storage latency). Checked by: a unit test in `test/cluster/`.
5. Every unit's segments are in order, don't overlap, end at the unit's end, and each
   wait segment names `cpu`, `network` or `disk`. Checked by: a test that runs a
   multi-stage query on 2 nodes of 2 cores with each engine and checks every
   `UnitFrame` (`test/execution/`).
6. Under `cpu: "model"` every run of a query takes the same simulated time, more
   nodes finish sooner, and an IO profile changes IO time only: the existing tests of
   these pass with no change to what they assert. Checked by: `npm test`.
7. The timeline shows a lane per thread, named by the engine (kostka "W0"; Spark
   "executor 0 · slot 1"), with waits hatched by kind and a legend. Checked by: a run
   in the browser for both engines on 2 nodes of 2 cores.
8. `README.md`'s cluster section describes threads and the three resources, and the
   Spark tutorial's "Side by side" step no longer says slots run on cores or share
   one IO channel. Checked by: reading them (the tutorial in the browser).
9. Every query returns the same rows as before (the SQLite comparison passes); the
   type check, `npm test` and `npm run build` pass.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
