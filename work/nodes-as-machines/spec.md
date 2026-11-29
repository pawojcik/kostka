# Nodes as machines

- **Status:** Done (2026-11-29)
- **Affects:** `src/cluster/` (all of it), `src/execution/engine.ts`, `src/engines/kostka/sim.ts`, `src/engines/kostka/unit-context.ts`, `src/engines/kostka/engine.ts`, `src/engines/kostka/worker/`, `src/engines/spark/sim.ts`, `src/engines/spark/engine.ts`, `src/engines/spark/executor/`, `src/ui/session.ts`, `src/ui/app/` (`timeline.tsx`, `query.tsx`, `store.ts`, `tutorial.tsx`, `engines/`), `test/cluster/`, `test/engines/`, `test/helpers/toy-engine.ts`, `test/api/sql-vs-sqlite.test.ts`, `README.md`

## Context

A node is one simulated machine of the cluster (`cluster/node.ts`). Today the engines'
own concepts sit on the hardware one to one, and the two are mixed in the code:

- **Each engine builds its own nodes.** `engines/kostka/sim.ts` and
  `engines/spark/sim.ts` each make `cluster.nodes` `Node`s, with a `MemoryPool` named
  in the engine's words (`"W0"`, `"executor 0"`) and with the engine's advice.
- **A runner is a node.** kostka's worker *i* is node *i*; Spark's executor *i* is
  node *i*. `stopNode(3)` fails with "there is no worker W3".
- **A Spark slot is a core.** Slot *s* runs its tasks on core *s*, so a node with 4
  cores has 4 slots, and there is no way to have more or fewer. A kostka worker runs
  its splits on core 0 only: on a node with 4 cores, 3 are never used.
- **A unit holds its core while it waits for IO.** A core runs one unit at a time
  from its start to its end, CPU and IO alike.
- **One IO channel per node.** Reading table storage, the network and the local disk
  all share one bandwidth (`IoChannel`).
- **The node's frame holds the engine's state.** `frameOf` spreads the worker's or
  executor's fields into the node's frame, and the workbench draws a node as a
  worker card (kostka) or an executor card (Spark).
- **The node decides what spills.** `MemoryPool` (`cluster/memory.ts`) is the spill
  policy of both engines, inside the infrastructure.
- **No metrics over time.** A node has totals (`time`, `bytes`) and its state right
  after each step, but nothing shows how busy its CPU, network or disk were over
  time, or how its memory filled up.

`ClusterConfig` also still accepts `workers`, the name `nodes` had when a node was a
worker.

## Goals

1. **G1: A node is a machine, and nothing else.** The cluster (`cluster/`) builds the
   nodes once, from `ClusterConfig`, before any engine runs. A node has cores, a
   network interface, a local disk and memory, and knows nothing of engines: no
   worker, executor, slot, pipeline or stage in its code, its errors or its frame.
2. **G2: Each engine places its own runners on the nodes, as its own settings.**
   kostka places **workers per node** (default 1). Spark places **executors per node**
   (default 1), each with **slots per executor** (default: the node's cores). The
   number of runners and slots no longer depends on the hardware, and the hardware no
   longer depends on them.
3. **G3: The node's resources are modeled separately.** Cores, the network and the
   disk are each a resource with its own bandwidth, and units wait for whichever one
   is busy: a unit waits for a core only for its CPU work, for the network only for
   its network transfers, and for the disk only for its disk IO. A transfer between
   two nodes uses both ends: the reader's network in and the sender's network out.
   Table reads go over the network.
4. **G4: The engine controls what it does with the node's memory and disk.** The node
   only accounts for capacity (reserve, free, or fail when full). Deciding what
   spills, and when, is each engine's.
5. **G5: Every node records its metrics over time:** CPU (busy cores of all cores),
   network in and out, disk read and write (bytes per second), memory used and disk
   used, in simulated time, exactly as the units used them.
6. **G6: The workbench shows the machines and the engines apart.** A shared **Nodes**
   tab, the same for every engine, shows each node's metrics as charts over time,
   with the current step marked. The engines' own tabs show only the engine's
   concepts (workers; executors and slots), each with the node it runs on.

## Non-goals

- **A kostka worker running several splits at once.** A worker still runs one split
  at a time. Running more changes the worker's domain (splits sharing its memory,
  its queues and its cache), which is a project of its own.
- **File caching** of table data on a node. Every table read goes over the network.
- **The scheduler and table storage as machines.** The coordinator, the driver and
  table storage are not nodes: messages to the scheduler and table reads book only
  the node's end.
- **Different nodes.** Every node has the same cores, memory, disk and IO profile.
- **Moving `batchRows`, `splitRows` and `cpu` out of `ClusterConfig`.** They are not
  about the machines, but they stay where they are.
- **Changing results.** The rows of every query stay the same.
- **Keeping simulated times as they are.** They change, because the model of the
  hardware changes (see Compatibility).

## Design

### The layers

```mermaid
flowchart TB
  subgraph shared[shared layers]
    api[api/ and ui/session.ts] --> eng[execution/engine.ts<br/>Engine, Execution, ExecState]
  end
  eng --> ksim & ssim
  subgraph kostka[engines/kostka]
    ksim[sim.ts: places workers on nodes] --> kdom[coordinator/, worker/<br/>domain, incl. the worker's memory manager]
  end
  subgraph spark[engines/spark]
    ssim[sim.ts: places executors and slots on nodes] --> sdom[driver/, executor/<br/>domain, incl. the executor's memory manager]
  end
  ksim & ssim --> cluster
  subgraph cluster[cluster/: infrastructure, knows no engine]
    cl[Cluster: nodes, data plane, loop] --> node[Node: cores, network, disk, memory, metrics]
  end
```

`cluster/` is the infrastructure. The engines' domains (coordinator and workers;
driver and executors) don't change their protocols. Only the adapters (`sim.ts`,
`unit-context.ts`) and the memory managers move.

### The cluster and its nodes

`cluster/cluster.ts` (new) builds the machines from `ClusterConfig`:

```ts
class Cluster {
  readonly config: ClusterConfig;
  readonly nodes: readonly Node[];
  readonly plane: DataPlane;
  /** Starts a thread on node `node`: an engine's runner, or one of its slots. */
  thread(node: number, name: string): Thread;
  /** Node `n` fails now, with everything on it. */
  stop(n: number): void;
}
```

A **node** (`cluster/node.ts`) is a machine. It has four resources and its metrics:

| resource | what it is | shared by | priced by |
|---|---|---|---|
| **cores** | `cores` of them; each runs one thread's CPU work at a time | the node's threads | CPU time (measured, or the cost model) |
| **network in** | the receiving side of the node's interface: table reads, and blocks read from other nodes | the node's threads, and nothing else | latency and MB/s of the IO profile (table reads: the slower of storage and network) |
| **network out** | the sending side of the node's interface: blocks other nodes read from it | every node reading from it | the same as network in |
| **disk** | the local disk: spills, Spark's shuffle files | the node's threads | latency and MB/s of the IO profile |
| **memory** | a capacity in bytes | the node's runners | nothing: it is space, not time |

The disk also has a capacity. Memory and disk capacity are **accounts**: reserve
bytes, free them, or fail with `OutOfMemoryError` or `OutOfDiskError` when the
reservation doesn't fit. The error names the node and the numbers; the engine adds
its own advice to it.

A **thread** (`cluster/thread.ts`, new) is a sequence of units on one node: it runs
one unit at a time, on its own clock. An engine starts the threads it needs: kostka
one per worker, Spark one per slot. A thread is not a core. Its unit asks the node for
each piece of work in turn:

```mermaid
sequenceDiagram
  participant U as Unit (on a thread)
  participant C as Node cores
  participant N as Node network
  participant D as Node disk
  U->>N: read 2 MB of table storage from t
  N-->>U: booked from t1 (waited t1 - t)
  U->>C: 3 ms of CPU from t2
  C-->>U: booked on a free core from t3 (waited t3 - t2)
  U->>D: spill 1 MB from t4
  D-->>U: booked from t4 (free, no wait)
```

Each resource is booked as the IO channel is today: a piece of work starts at the
earliest time, from the unit's cursor on, when the resource is free for as long as
it takes. Cores are a resource with capacity `cores` (that many pieces of CPU work at
once). Network in, network out and the disk each have capacity 1. The interface is
full duplex: sending and receiving don't wait for each other. The time spent waiting
is a wait segment that names the resource (`wait:cpu`, `wait:network`, `wait:disk`),
so the timeline shows what a unit waited for.

**A transfer between two nodes books both ends.** When a unit on node A reads a block
that node B holds, the transfer needs A's network in and B's network out at the same
time. It starts at the earliest time, from the unit's cursor on, when both are free
for as long as it takes, and holds both:

```mermaid
sequenceDiagram
  participant U as Unit on node A
  participant AI as A: network in
  participant BO as B: network out
  U->>AI: 4 MB from t: free from?
  AI-->>U: t1
  U->>BO: free from t1?
  BO-->>U: t2 (busy serving another reader)
  U->>AI: free from t2?
  AI-->>U: t2
  Note over U,BO: both free from t2: book both, wait:network from t to t2
```

So a node that serves its blocks to many readers makes them take turns on its
network out, and its chart shows it; its own reads (network in) are not slowed by
that. A read of a block on the same node uses no network.

**Forgetting old bookings.** Today a node forgets the bookings that end before its
own earliest core's clock. With bookings made from other nodes that is no longer
safe: a reader on A may book B's network out at a time before B's clocks. Instead,
every resource forgets the bookings that end before the loop's current time, the
same for all nodes: the loop always does the earliest thing next, so no booking can
start before it.

So a node with 2 cores and 6 threads (Spark: 6 slots) runs at most 2 tasks' CPU work
at once. The others wait for a core, or use the network or the disk meanwhile.

### Metrics

The node records every piece of work it books, with the step it was booked in:
`{ resource, start, end, bytes }`. Memory and disk accounts record each change:
`{ at, used }`. That is enough to compute, exactly, for any span of simulated time:

- **CPU:** the busy core time in it, divided by `cores` × its length (0 to 100%).
- **Network in and out, disk read and write:** the bytes moved in it, divided by its
  length (MB/s). A piece of work spreads its bytes evenly over its time.
- **Memory and disk used:** the highest value in it.

`Node.metrics(at, buckets)` returns the series as they were right after step `at`
(only the work booked up to that step counts), cut into `buckets` equal spans from 0
to the elapsed time. The state of an execution carries them for every node, with 120
buckets, so the workbench draws them without computing anything.

### Placement and memory, in each engine

Each engine's `sim.ts` places its runners on the cluster's nodes. The runner's
domain gets a number of its own, not the node's:

- **kostka:** setting `workersPerNode` (1 to 8, default 1). Workers `W0`, `W1`, … are
  placed in turn: worker *w* is on node `w % nodes`. Each worker has one thread. The
  planner's partition count is the number of workers (`nodes × workersPerNode`), as
  it is the number of nodes today.
- **Spark:** settings `executorsPerNode` (1 to 8, default 1) and `slotsPerExecutor`
  (1 to 64, default: the node's cores). Executor *e* is on node `e % nodes`, with one
  thread per slot. The default number of shuffle partitions is the number of slots
  (`executors × slotsPerExecutor`), as it is `nodes × cores` today.

**Memory managers.** The spill policy (`MemoryPool` today: blocks spill oldest first,
state that can't spill fails with `OutOfMemoryError`) moves out of `cluster/` into
each engine's domain. kostka's worker and Spark's executor each have their own memory
manager, behind a port the domain defines, with the node's memory and disk accounts
underneath. The node's memory is split evenly between the runners on it (as Spark's
executor memory is): each worker or executor may reserve at most
`memory / runners on the node`. A Spark task's share is its executor's memory divided
by `slotsPerExecutor`. The disk is the node's, shared by its runners. The engines may
keep sharing one spill policy's code for now, but each engine owns its own copy of
the decision.

**Reads.** A runner reads another runner's block (kostka's pieces, Spark's shuffle
files) through the data plane. If the block is on the same node, it is a local read
(memory, or the disk if spilled), with no network. Otherwise it comes in through the
reader's network.

### Failures and limits

- `stopNode(n)` stops node *n*: every thread on it stops, and every block in its
  memory or on its disk is gone. kostka's coordinator gets a `WorkerGone` for each
  worker on the node, and Spark's driver an `ExecutorLost` for each executor. Both
  schedulers already recover from several runners gone. The error for a node that
  doesn't exist names the node ("there is no node 3; the cluster has nodes 0 to 1"),
  not a worker.
- A reservation that doesn't fit the node's memory or disk fails the unit with
  `OutOfMemoryError` or `OutOfDiskError`. The message says which node, how much was
  needed and how much was free, then the engine's advice (fewer runners per node,
  more memory).
- More threads than cores is allowed: the units wait for a core. More workers or
  executors per node than fit in memory is allowed too: their shares are smaller,
  so they spill more or fail.
- A query with no units (an empty table) gives every node empty series.

### Compatibility

- **Results:** the same rows for every query, engine and setting. They are still
  checked against SQLite.
- **Times change.** Storage reads go over the network, the network and the disk no
  longer share bandwidth, and a unit holds a core only for its CPU work. What stays
  true: under `cpu: "model"`, every run of a query takes the same simulated time
  and has the same steps; more nodes finish sooner; an IO profile changes IO time
  only. The existing tests of those relations pass unchanged.
- **The `workers` cluster setting is removed.** It was the old name of `nodes`. Giving
  it fails with an error that says to use `nodes` for the machines and kostka's
  `workersPerNode` for its workers. Tests that use it change to `nodes`.
- **The IO profiles keep their names and numbers.** Their labels change where they
  speak of local storage: "fast" reads table storage over a 10 Gbit/s network.
- **ExecState:** `nodes` holds only the machines' frames and metrics. Each engine
  puts its runners in fields of its own (kostka: `workers`, each with its `node`;
  Spark: `executors`, each with its `node` and `slots`). A `UnitFrame` names its
  `node` and its `thread` (the engine's lane) instead of a `core`.
- **The defaults behave as today in shape:** one worker or executor per node, and as
  many Spark slots as cores.

### Workbench and docs

- **A new shared tab, Nodes**, after the engine's own tabs, for every engine. A card
  per node: its status, its cores, memory and disk, its Stop button (a failure), and
  four charts over simulated time:
  1. **CPU:** busy cores, 0 to 100%;
  2. **Network:** in and out, MB/s;
  3. **Disk IO:** read and write, MB/s;
  4. **Memory and disk used:** against their capacities.

  A vertical line marks the current step's time, so stepping through a query shows
  the charts fill in. The charts are SVG drawn by the workbench (no new dependency).
  They share one time axis across nodes, so nodes can be compared.
- **The timeline** has a row per node and a lane per thread, named by the engine
  ("W2", "executor 1 · slot 0"). Waits are hatched by what they waited for (core,
  network, disk), with a legend.
- **kostka's Workers tab:** a card per worker, with the node it is on, its queues,
  its cache, and its memory share and what it holds. Machine numbers (bytes moved,
  the node's disk) move to the Nodes tab.
- **Spark's Executors tab:** a card per executor, with its node, its slots (busy or
  free), its memory share, the shuffle files and broadcasts it holds.
- **Options:** kostka shows Workers per node. Spark shows Executors per node and
  Slots per executor.
- **The Stop button** stops a node, and lives on the Nodes tab. A worker or executor
  card says when its node is gone.
- **`README.md`:** the cluster section describes nodes as machines (their resources,
  threads, metrics), and each engine's section describes its placement settings and
  memory manager.
- **Tutorials:** the Spark tutorial's "Two cores per node" and "Side by side" steps are
  rewritten for slots and cores. A new tutorial step shows the Nodes tab: a query on
  2 nodes, the CPU and network charts, and a node stopped.

## Exit criteria

1. (G1) `cluster/` contains no engine concept: no import from `engines/`, and none of
   the words worker, executor, slot, coordinator, driver, pipeline, stage or split in
   its code, comments or error messages. Checked by: a rule in
   `test/architecture.test.ts`. Tasks: 04.
2. (G1) For both engines, every frame in `state().nodes` has exactly the node frame's
   fields (status, cores, memory, disk, bytes, metrics) and nothing the engine added.
   Checked by: a test in `test/execution/` run against each engine in the registry. Tasks: 03.
3. (G1) The cluster is built by `Cluster` from `ClusterConfig` before the engine
   starts, and both engines' `sim.ts` take it rather than build `Node`s. Checked by: a
   test that runs the toy engine (`test/helpers/toy-engine.ts`) on a `Cluster` it is
   given, and a check that no file under `src/engines/` calls `new Node(`
   (`test/architecture.test.ts`). Tasks: 03.
4. (G2) kostka with `workersPerNode: 3` on 2 nodes has 6 workers, on nodes 0, 1, 0,
   1, 0, 1, and plans for 6 workers ("auto" shuffle partitions: 2 per worker, so 12);
   its result equals SQLite's. Checked by: a test in
   `test/engines/kostka/`, and the configuration added to
   `test/api/sql-vs-sqlite.test.ts`. Tasks: 05.
5. (G2) Spark with `executorsPerNode: 2` and `slotsPerExecutor: 3` on 2 nodes of 2
   cores has 4 executors with 3 slots each, and its default shuffle partitions are 24
   (2 per slot); with the defaults on 2 nodes of 4 cores it has 2 executors of 4
   slots. Results equal SQLite's. Checked by: a test in `test/engines/spark/`, and the
   configurations added to `test/api/sql-vs-sqlite.test.ts`. Tasks: 06.
6. (G2) Stopping a node with 2 kostka workers on it gives the coordinator a
   `WorkerGone` for each, and the query returns the same rows as without the
   failure, when the node is stopped at any of many steps. The same for a node with 2
   Spark executors and `ExecutorLost`. Checked by: recovery tests in
   `test/engines/kostka/` and `test/engines/spark/`. Tasks: 05, 06.
7. (G3) On a node with 2 cores and 6 threads, no more than 2 units do CPU work at
   any moment, and a unit that found both cores busy has a `wait:cpu` segment. Checked
   by: a unit test of `Node` and `Thread` in `test/cluster/`, with no engine. Tasks: 01.
8. (G3) On one node, a unit's network read and another unit's disk write at the same
   time don't wait for each other; two network reads at the same time do, the second
   with a `wait:network` segment. Checked by: a unit test in `test/cluster/`. Tasks: 01.
9. (G3) A unit holds no core while it waits for or does network or disk IO: on a node
   with 1 core, one thread's CPU work runs during another thread's network read.
   Checked by: a unit test in `test/cluster/`. Tasks: 01.
10. (G3) A read of a block on node B from a unit on node A books A's network in and
    B's network out over the same interval: two units on different nodes that read
    from B at the same time take turns (the second has a `wait:network` segment),
    while B's own network reads at that time don't wait. Checked by: a unit test in
    `test/cluster/`, with no engine. Tasks: 02.
11. (G3) A table read is counted as the node's network in, priced by the slower of
    the profile's storage and network bandwidth, and a read of a block on the same
    node moves no network bytes. Checked by: unit tests in `test/cluster/`, and a
    kostka test with `workersPerNode: 2` on 1 node whose pieces are read with no
    network bytes. Tasks: 01, 05.
12. (G4) The node's memory and disk accounts reserve, free and fail with
    `OutOfMemoryError` or `OutOfDiskError` (naming the node, the bytes needed and
    free) without spilling anything. Spilling is decided by the engines' memory
    managers, each unit-tested in its engine's domain tests with a fake account and
    no cluster. Checked by: `test/cluster/` and the engines' domain tests. Tasks: 04.
13. (G4) Each runner's memory share is the node's memory divided by the runners on
    it: 2 kostka workers on a node of 4 MB may hold at most 2 MB each, and a task in
    an executor with 4 slots on such a node (2 executors) at most 0.5 MB. Checked by:
    tests in `test/engines/kostka/` and `test/engines/spark/`. Tasks: 05, 06.
14. (G5) For any execution and step, each node's series are exact: the CPU series
    times `cores` times the bucket length sums to the node's CPU time booked up to
    that step; the network-in series times the bucket length sums to its network-in
    bytes (the same for out, disk read and write); the memory series' highest value
    is the peak used up to that step. Checked by: a unit test in `test/cluster/` and a
    test of both engines in `test/execution/`. Tasks: 07; 09 for a stopped node.
15. (G5) Under `cpu: "model"`, two runs of the same query give the same metrics at
    every step. Checked by: a test in `test/execution/`. Tasks: 07.
16. (G6) The workbench has a Nodes tab for both engines, with a card per node and its
    4 charts, a line at the shown step's time that moves as the step changes, and a
    Stop button that stops the node. The engines' tabs show workers and executors with
    their node, and no machine numbers. Checked by: a test of the series the charts
    draw (`test/ui/`), and a run in the browser for both engines, with a node stopped. Tasks: 08.
17. (G1–G6) Every query returns the same rows as before for every engine and
    setting; the existing tests of simulated time (determinism under the cost
    model, more nodes finish sooner, IO profiles change IO time only) pass unchanged;
    the type check, `npm test` and `npm run build` pass; `README.md` and the
    tutorials describe the new model. Checked by: `npm test`, the type check, the
    build, and reading the README and the tutorials in the browser. Tasks: every task; 08 last.

## Alternatives considered

- **Decouple the code only, with today's placement fixed** (one runner per node,
  Spark slots = cores). Simpler, but nothing a learner sees would change: the
  separation is only visible when the placement can differ from the hardware.
- **Book only the reader's end of a transfer.** Simpler booking, but a node serving
  shuffle files to many readers would never be a bottleneck, and its network out
  chart would show bytes that cost it nothing.
- **Keep one IO channel per node.** Times would stay closer to today's, but the
  network and disk charts would mean little, and real machines don't work that way.
- **A unit holds its core for its whole run** (as today). Simpler booking, but a unit
  waiting for the network would show as a busy CPU, and more slots than cores would
  have no effect.
- **Metrics as samples at each step** (the node's totals after every step). Steps are
  uneven in time and units overlap, so the charts would be wrong between steps. The
  bookings already say exactly when each resource was used.
- **A charting library.** It would be a new dependency for four kinds of simple
  charts; SVG drawn by the workbench is enough.
- **Keep the spill policy in `cluster/`, shared.** It is a decision about the
  engine's data (what to spill, when to fail), not about the machine. Spark and
  kostka handle memory differently in reality, and this project should let them.

## Unreachable goals

None.

## Changes during execution

- **01:** the rule that bookings are forgotten by the loop's current time (planned for
  02) came with 01: with threads, the old floor (the earliest core's clock) no longer
  meant anything. 02 keeps the booking of both ends.
- **01:** `Node.thread()` takes no name: the engines' views name the lanes. The
  `Cluster.thread(node, name)` of the design is left to 03.
- **03:** `Cluster.thread(node)` takes no name either, for the same reason.
- **03:** the cluster builds the memory pools and names them after the node ("node 0
  ran out of memory …"), not after the engine's runner ("W0", "executor 0"): keeping
  those names would have needed an engine hook in `cluster/` that 04 removes.
- **03:** the refusal of the old `workers` setting lives in `api/query.ts`, not
  `cluster/config.ts`, so that `cluster/` never names kostka's workers.
- **03:** `QueryOptions.cluster` still has `workers?: unknown` in its type, so a query
  can be refused with a clear message; 05 should revisit it when it adds
  `workersPerNode`.
- **04:** a node's disk capacity account is `node.diskSpace` (`node.disk` was already the
  disk's IO resource).
- **04:** Spark's executor never spills from memory: nothing it held could spill before
  either, so that dead branch is gone; shuffle files and spilled runs go straight to disk.
- **04:** the byte counters `spill_written` and `spill_read` are now `disk_written` and
  `disk_read`, counted on every disk IO: a node can't tell a spill from a shuffle file.
- **04 (for 06):** Spark's `TaskMemory` advice still says "fewer cores (memory /
  cores)"; 06 should say slots.
- **05:** exit criterion 4 said "plans 6 partitions"; the planner has always made
  "auto" 2 shuffle partitions per worker, so it now says "plans for 6 workers".
- **06:** exit criterion 5 said "default shuffle partitions are 12"; "auto" makes 2
  per slot, so it now says 24. 06 also fixed Spark's sim.ts sending an executor's
  events from the node with the executor's number, not from its own node.
- **09 (ad hoc):** 08's review found that a stopped node still showed disk used, and
  that its charts went on past its stop (units are booked ahead of the loop). Task 09
  makes a stopped node show nothing after its stop, as **Failures and limits** says.
