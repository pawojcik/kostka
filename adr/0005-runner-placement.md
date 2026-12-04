# 0005: Each engine places its own runners on the nodes

- **Status:** Accepted (2026-11-29); kostka's part superseded by 0009
- **Project:** `work/nodes-as-machines/spec.md`
- **Affects:** `src/engines/kostka/engine.ts`, `src/engines/kostka/sim.ts`,
  `src/engines/kostka/unit-context.ts`, `src/engines/spark/engine.ts`,
  `src/engines/spark/sim.ts`, `src/engines/spark/driver/`, `src/api/query.ts`,
  `src/ui/app/query.tsx`

## Context

Before, the number of runners came from the hardware: one kostka worker per node,
and one Spark executor per node with a task slot per core (ADRs 0001 and 0002). The
cluster setting `workers` was the number of nodes. So a learner could not see what
changes when an engine runs more, or fewer, things on the same machines.

## Decision

Placement is an engine setting, not a cluster setting. The cluster has `nodes` (the
old `workers` is refused, with a message naming the new settings).

- **kostka:** `workersPerNode` (1 to 8, default 1). Worker *w* is on node
  `w % nodes`. The planner plans for all the workers (nodes × workersPerNode), so
  "auto" shuffle partitions are 2 per worker.
- **Spark:** `executorsPerNode` (1 to 8, default 1) and `slotsPerExecutor` (1 to 64,
  default "auto": the node's cores). Executor *e* is on node `e % nodes`.
  `SparkPlacement` holds nodes, executorsPerNode, slotsPerExecutor and executors
  (= nodes × executorsPerNode). "auto" shuffle partitions are 2 per slot.

## Design

```mermaid
flowchart LR
  subgraph N0["node 0 (2 cores)"]
    W0["W0 thread"]
    W2["W2 thread"]
  end
  subgraph N1["node 1 (2 cores)"]
    W1["W1 thread"]
    W3["W3 thread"]
  end
```

- Each kostka worker runs its splits on a thread of its own; each Spark slot is a
  thread. Their units share the node's cores, network and disk (ADR 0003).
- A runner's memory share is the node's memory divided by the runners on it; a Spark
  task's is its executor's share divided by its slots (ADR 0004).
- Runner ids and node ids differ now. A local read is decided by node
  (`RunContext.nodeOf`), and a runner's events are sent into the loop from its node,
  so stopping a node loses exactly the undelivered events of the runners on it.
- Stopping a node gives kostka's coordinator a `WorkerGone` for each worker on it,
  and Spark's driver an `ExecutorLost` for each executor; `MapOutputTracker.lostWith`
  loses only the files of the executor named, not of every executor on its node.

## Consequences

- The workbench's Options show the settings; the timeline has a lane per thread.
- `test/api/sql-vs-sqlite.test.ts` covers 3 workers per node and 2 executors × 3
  slots, and the recovery tests stop each node with several runners on it.
- Tests with one runner per node hid two places where a runner id was used as a
  node id; tests now use setups where they differ.

## Alternatives considered

- **Keep placement fixed to the hardware:** the separation of machine and engine
  would not be visible.
