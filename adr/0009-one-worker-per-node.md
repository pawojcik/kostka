# 0009: One worker per node, a split per core, at most 2 × cores splits per worker

- **Status:** Accepted (2026-12-04)
- **Project:** `work/node-workers-prefetch/spec.md`
- **Affects:** `src/engines/kostka/worker/worker.ts`,
  `src/engines/kostka/worker/memory.ts`,
  `src/engines/kostka/coordinator/coordinator.ts`, `src/engines/kostka/sim.ts`,
  `src/engines/kostka/engine.ts`, `src/cluster/thread.ts`,
  `src/ui/app/engines/kostka/workers.tsx`, `tla/KostkaProtocol.tla`,
  `tla/MC*.cfg`, `README.md`

## Context

Before, kostka placed `workersPerNode` workers on each node (ADR 0005). Each ran one
split at a time, with a fixed share of the node's memory and its own cache of hash
tables. So a broadcast build side was built once per worker, not once per node, and
a hash table couldn't use memory another worker on the node left free.

The coordinator queued up to 2 splits per worker **and per pipeline**. When several
pipelines ran at once the queues added up (X1 queued 6 splits on one worker). That
committed work to a busy worker while another had none, made a `Limit` run splits
after it had enough rows, and gave recovery more to undo.

The TLA+ model (ADR 0008) had one known bug: `Coordinator.enough` skipped a split
that `recover` had put back, so a `Limit` query could get stuck after a stop.

## Decision

- **One worker per node.** It runs up to `cores` splits at once, one per core, with
  one memory manager (the node's whole memory) and one cache of hash tables for the
  node. The `workersPerNode` setting is gone.
- **At most `2 × cores` splits not done per worker**, of every pipeline together:
  one running and one next per core. The coordinator keeps the rest pending and
  gives room to the running pipelines in the order they became ready. The worker
  asserts the limit on `AddSplits`, counting queued splits and the ones still
  running until their end.
- The protocol's commands and events are unchanged: the coordinator still decides who
  gets what.
- **The model went first.** `KostkaProtocol.tla` got `Cores`, a split's start and
  finish as separate steps, `CoresBounded` and `QueuesBounded` (per worker), and TLC
  checked the design before the code changed. The `Limit` bug is fixed in the model
  and the code: `enough` skips only splits never sent (attempt 0), and it runs before
  the worker is refilled. `tla/KNOWN.md` lists no bug.

## Design

```mermaid
flowchart LR
  C[Coordinator] -- "AddSplits (≤ 2 × cores not done)" --> W
  subgraph Node
    W[Worker] --> Q[queue, all pipelines, by arrival]
    Q --> C1[core 1]
    Q --> C2[core 2]
    W --- M[one memory manager]
    W --- H[one hash-table cache]
  end
  W -- "SplitDone / SplitFailed" --> C
```

- **Domain:** `WorkerNode` (worker.ts) keeps one queue of every pipeline's splits;
  `next` gives the split that arrived first (`Work.order`, an arrival counter, so
  splits sent at the same time start in order). `held(now)` counts the queued splits
  and the runs that end after `now`. A hash table two splits need is built once; a
  split that needs it before it is ready waits for it (`waitUntil`).
- **Coordinator:** `dispatch` fills each worker up to `queueDepth` (= 2 × cores);
  `splitDone` first skips the splits a `Limit` no longer needs, then gives the freed
  place to its pipeline, then to the rest.
- **Infrastructure:** `sim.ts` gives each node `cores` threads (one timeline lane
  each) and starts a split on the first free one. It runs a worker's splits one after
  another even when their times overlap on two cores, so the state of two running
  splits is never held at once: each may use the node's whole memory, and only the
  pieces they wrote count together.
- **Workbench:** the Workers tab shows one card per node with a lane and a chip per
  core; memory is the node's.

## Consequences

- A build side is held once per node, and a split can use all the memory the node
  has free.
- Fewer splits are committed early: a `Limit` stops sooner, and recovery has less to
  undo.
- Runs on 2 cores have their own golden entries (`<key> · 2 cores`); 1-core runs are
  unchanged.
- The simulation does not interleave two running splits' state: a node's memory peak
  on 2 cores is lower than a real machine's could be. The README says so.
- The Spark-style engine's placement (`executorsPerNode`, `slotsPerExecutor`) stays
  as ADR 0005 has it.

## Alternatives considered

- **One worker per core:** keeps a build side per core and splits the memory again,
  the problem this change removes.
- **Workers pull work from the coordinator:** a protocol change, with no gain for the
  simulation; the push protocol and its model stay.
- **2 splits per worker per pipeline (as before):** the queues add up with the number
  of pipelines running.
