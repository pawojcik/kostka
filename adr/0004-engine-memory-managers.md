# 0004: The node accounts for memory and disk; each engine decides what spills

- **Status:** Accepted (2026-11-29)
- **Project:** `work/nodes-as-machines/spec.md`
- **Affects:** `src/cluster/account.ts`, `src/engines/kostka/worker/memory.ts`,
  `src/engines/spark/executor/memory.ts`, `src/engines/spark/executor/task-memory.ts`,
  `src/engines/spark/executor/ports.ts`

## Context

Before, the spill policy lived in the shared cluster code: the node itself decided
what to move to disk when memory was full. That is a decision about the engine's
data (which blocks can move, what must fail), not about the machine, and kostka and
Spark make it differently.

## Decision

A node's memory and the space on its disk are **accounts** (`Account`): they reserve
bytes, free them, or refuse with `OutOfMemoryError` / `OutOfDiskError` (naming the
node, what needed the bytes, how many and how many were free, and the caller's
advice). They never spill. Each engine has a **memory manager** in its domain that
decides what stays in memory and what goes to disk, over a port (`NodeAccount`) that
the cluster's accounts satisfy.

## Design

```mermaid
flowchart TB
  subgraph domain["engine domain"]
    WM["kostka WorkerMemory: spills blocks, oldest first; state can't spill"]
    EM["Spark ExecutorMemory: never spills; files go straight to disk"]
    TM["Spark TaskMemory: the executor's share / slots"]
    TM --> EM
  end
  P(["NodeAccount (port)"])
  WM --> P
  EM --> P
  P --> ACC["cluster Account: memory, disk space"]
```

- **kostka** (`worker/memory.ts`): a worker holds blocks (pieces waiting for their
  readers, which can spill) and state that can't (hash tables, groups, sort buffers).
  When something doesn't fit its share, blocks spill to the node's disk, oldest first;
  state that still doesn't fit fails the split.
- **Spark** (`executor/memory.ts`, `task-memory.ts`): an executor holds its tasks'
  state and its broadcasts; shuffle files and a Sort's runs are written straight to
  disk. It never spills; a task has a fixed share (the executor's share divided by
  its slots), and a Sort spills by writing a run itself.
- **Shares:** a runner's share is the node's memory divided by the runners on it
  (ADR 0005).
- When a node is stopped its accounts are cleared, and the node records that drop at
  the time of the stop (ADR 0006).

## Consequences

- Each manager is unit-tested in its engine's domain tests with a fake account and
  no cluster.
- The node can't tell a spill from a shuffle file: both are disk IO and disk space.
- "More runners, less memory each" is plain in both engines. Spark's unified memory
  manager (tasks borrowing from each other) is not modelled.

## Alternatives considered

- **Keep one spill policy in `cluster/`, shared:** it is the engine's decision, and
  real engines differ.
