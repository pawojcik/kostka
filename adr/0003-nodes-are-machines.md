# 0003: A node is a machine, with cores, a network and a disk booked apart

- **Status:** Accepted (2026-11-29)
- **Project:** `work/nodes-as-machines/spec.md`
- **Affects:** `src/cluster/` (`cluster.ts`, `node.ts`, `resource.ts`, `thread.ts`,
  `blocks.ts`, `loop.ts`), `src/engines/kostka/sim.ts`, `src/engines/spark/sim.ts`,
  `test/helpers/toy-engine.ts`

## Context

Before, a node was half a machine and half an engine's runner. Each engine's
`sim.ts` built its own nodes. A node had one IO channel for everything, a unit held a
core for its whole run, and a transfer between nodes was booked only on the reader.
So a unit waiting for the network showed as a busy CPU, a node serving shuffle files
to many readers was never a bottleneck, and the hardware decided how many runners
an engine had (one kostka worker, or one Spark executor, per node). ADR 0001 set this
up ("one worker per node, using one core"); this ADR replaces that part of it.

## Decision

The cluster is infrastructure that knows no engine. `Cluster` builds the nodes, the
data plane and their block stores once, from `ClusterConfig`, before any engine
starts. An engine is given the cluster and starts its own **threads** on its nodes.
A node has four resources, booked separately: its **cores** (`cores` of them), its
**network in**, its **network out** and its **local disk** (one transfer at a time
each). A unit waits only for the resource its next piece of work needs, and holds no
core while it waits for or does IO.

## Design

```mermaid
flowchart LR
  subgraph cluster["cluster/ (infrastructure)"]
    C[Cluster] --> N0[Node 0]
    C --> N1[Node 1]
    C --> DP[data plane]
    N0 --- R0["cores · net in · net out · disk"]
    N0 --- A0["accounts: memory, disk space"]
    N0 --- B0[block store]
  end
  K["kostka sim.ts: workers"] -- threads --> N0
  S["Spark sim.ts: executor slots"] -- threads --> N1
```

- **`Resource`** (`resource.ts`): lanes of booked intervals that never overlap; a
  piece of work goes to the lane where it can start earliest. It can also say when a
  piece would start without booking it.
- **`Thread` and `Unit`** (`thread.ts`): a thread runs one unit at a time on its own
  clock. Each piece of work (CPU, table read, transfer, spill) books its resource
  from the unit's cursor on; the time a unit waited is a segment named for what it
  waited for (`wait:cpu`, `wait:network`, `wait:disk`).
- **Transfers book both ends:** reading a block held by another node needs the
  reader's network in and the holder's network out over the same interval; the unit
  asks both until they agree on a start. A read of a block on the same node moves no
  network bytes.
- **Table reads go over the network:** priced by the slower of the IO profile's
  storage and network bandwidth, and counted as the node's network in.
- **Failures:** `Cluster.stop(n, at)`, called by the loop, marks node *n* gone with
  everything on it; the events it sent that were not delivered are lost too. Each
  engine turns that into its own events (`WorkerGone` for each worker on the node,
  `ExecutorLost` for each executor).
- The node's frame (`NodeStatusFrame`) is the machine only: status, cores, memory,
  disk, bytes, and (ADR 0006) metrics. What runs on it is the engine's frame.

## Consequences

- An engine's placement no longer depends on the hardware (ADR 0005), and the
  hardware no longer depends on the engine. `test/architecture.test.ts` checks that
  `cluster/` names no engine concept and that no engine calls `new Node(`.
- Simulated times changed: the golden fixture was recorded again, with the same step
  counts.
- More slots or workers than cores now matter: their units wait for cores
  (`wait:cpu`), not for each other.

## Alternatives considered

- **Decouple the code only, one runner per node:** nothing a learner sees would
  change.
- **Book only the reader's end of a transfer:** a busy holder would never be a
  bottleneck.
- **One IO channel per node:** closer to the old times, but the network and disk
  would mean little.
- **A unit holds its core for its whole run:** a unit waiting for the network would
  show as a busy CPU.
