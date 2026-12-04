# One worker per node, a split per core, and prefetch of the next split

- **Status:** Done (2026-12-04)
- **Affects:** `tla/`, `tools/tla.mjs`, `src/engines/kostka/coordinator/`,
  `src/engines/kostka/worker/`, `src/engines/kostka/sim.ts`,
  `src/engines/kostka/engine.ts`, `src/engines/kostka/trace.ts`, `src/cluster/`,
  `src/ui/app/nodes.tsx`, `src/ui/app/charts.ts`, `src/ui/app/tutorial.tsx`,
  `src/ui/app/store.ts`, `src/ui/app/query.tsx`, `src/ui/style.css`, `package.json`,
  `.github/workflows/deploy.yml`, `test/`, `README.md`, `AGENTS.md`

## Context

kostka places `workersPerNode` workers on each node (an engine setting, 1 to 8,
default 1). Each worker runs one split at a time, has a fixed share of the node's
memory (the node's memory divided by its workers) and its own cache of hash tables.
On a node with several workers:

- a broadcast build side is built and held once per worker, not once per node;
- a hash table or a group of aggregates can't use the memory another worker on the
  node leaves free, because the shares are fixed.

The coordinator queues up to `k` = 2 splits **per worker and per pipeline**
(`queueDepth: 2` in `sim.ts`). When several pipelines run at once, the queues add
up: in TPC-DS's X1, three independent scans can queue 6 splits on one worker. A
queued split holds no data: the worker reads its files or pieces only when the split
starts, so its CPU waits for that IO every time. Queuing early commits work to a busy
worker while another one has nothing to do, makes a `Limit` run queued splits after
it has enough rows, and gives recovery more to undo.

The TLA+ model (`tla/KostkaProtocol.tla`) has one known bug in the code
(`tla/KNOWN.md`): `Coordinator.enough` skips a split that `recover` put back to
pending, so a `Limit` query can get stuck after a node stops.

The Nodes tab draws each node's CPU, network, disk IO and space as small SVG lines
with no axes and no values: you can't read what a value was at a point in time.

## Goals

1. **G1:** The TLA+ model describes the new design (one worker per node, up to `cores`
   splits running at once, one next split per core, prefetch), and TLC checks it
   with every property, `Terminates` included, before the code changes. The known
   `Limit` bug and any bug TLC finds on the way are fixed, in the model and in the
   code: `tla/KNOWN.md` lists none.
2. **G2:** kostka runs one worker on each node. The worker runs up to `cores` splits
   at once, one per core, with one memory manager and one cache of hash tables for
   the node. The `workersPerNode` setting is gone.
3. **G3:** The coordinator gives a worker at most `2 × cores` splits that are not
   done, across all pipelines (one running and one next per core). The commands
   and events of the protocol stay as they are.
4. **G4:** A worker prefetches the input of its next splits (the rows of a data file,
   or pieces from any node) while its running splits compute: into memory when there
   is room, otherwise to the node's disk. Prefetched data can spill when a running
   split needs the memory. A split that starts reads what was prefetched and pays only
   the rest of its IO.
5. **G5:** The Nodes tab shows each node as a full-width card with larger charts that
   have time and value axes. A cursor shows every series' value at the time under
   the pointer, at the same time on every node's charts. Both engines show it.
6. **G6:** The README, the tutorials and `AGENTS.md` describe kostka as it is
   afterwards; every tutorial was walked through and nothing in it is stale.

## Non-goals

- The protocol's messages: no new command or event, and no pulling of work by the
  workers. The coordinator still decides who gets what.
- Spilling state (hash tables, aggregate groups, sort buffers): it still can't spill.
  It is a separate project (spilling aggregation, a grace hash join or a sort-merge
  join).
- Choosing which pipeline a worker runs next to free buffers sooner (the order stays
  as today: least loaded worker first, pipelines in the order they became ready).
- The Spark-style engine's executors and slots (`executorsPerNode`,
  `slotsPerExecutor`): unchanged, except that it uses the new Nodes tab.
- Making X1 run on the default cluster: it needs state that spills.

## Design

### The model first

The model changes before the code, and TLC checks the design while it is cheap to
change. In `KostkaProtocol.tla`:

- `Workers` become one per node; each has `Cores` (a constant, 1 or 2 in the
  instances). `Run(w, p)` becomes "start a queued split while fewer than `Cores` run
  on `w`" and "finish a running split" as separate steps, so two splits of one worker
  can interleave.
- `QueueDepth` becomes one limit per worker across all pipelines: `2 × Cores` splits
  queued or running. `QueuesBounded` checks it; the `QueueTooDeep` mutation gives one
  more.
- Prefetch has no rows in the model, but it changes what a read sees: a queued split
  may have prefetched a piece before the piece's node stopped. A read of a lost
  piece then either fails (`SplitFailed` lost, as today) or succeeds, if it was
  prefetched before the stop. The model lets TLC choose either; the properties must
  hold both ways. A prefetched piece of a released buffer can't exist: a buffer is
  released only when every reader is done.
- The `Limit` bug: `enough` must not leave a needed output unmade. The fix in the
  code and the model is decided in the first task, from the two candidates in
  `KNOWN.md` (skip only splits that never ran, or leave the outputs of skipped
  splits out of a reader's splits), whichever keeps `EnoughRows` and makes
  `MCLimit` pass with `Terminates`. `MCLimitSafety` is then removed.
- **Larger instances, run on GitHub Actions.** The model is checked on more complex
  cases than the Pi can take: more workers, 2 cores, 2 stops, a plan with a shuffle
  join and a `Limit` together, liveness on the larger instances too. They are split
  in two tiers, as the tests are:
  - **local** (`npm run tla`): today's small instances, each under 5 minutes on the
    Pi, for a quick check while working on the model;
  - **full** (`npm run tla -- --full`, and CI): the local tier plus the larger
    instances. CI runs the configurations as a matrix of parallel jobs, one per
    configuration (or a few small ones together), so the tla check takes about as
    long as its slowest configuration. CI's budget for that slowest one is set in
    the first model task, after measuring TLC's states per minute and memory on a
    GitHub runner; no instance is shaped before it is measured with invariants only.
  The mutations and traces stay in their own CI job.
- **Agents rely on CI.** An implementor runs a model change on the local tier (one
  TLC at a time on the Pi) and leaves the full tier to CI on its task branch, as with
  the tests.

The protocol change TLC rejects is fixed in the model, then built. A bug TLC finds
in today's code that the new design keeps is fixed in the code too.

### The worker: one per node, a split per core

```mermaid
flowchart LR
  C[Coordinator] -- AddSplits --> Q[worker's splits<br/>at most 2 × cores]
  Q --> R1[core 0: running split]
  Q --> R2[core 1: running split]
  Q --> N[next splits:<br/>prefetching their input]
  N -- a core is free --> R1
  R1 & R2 & N --> M[one memory manager<br/>and one cache for the node]
  M -- spill pieces and prefetched data --> D[(node's disk)]
```

- `sim.ts` places one worker on each node: worker *n* is on node *n*. The worker has
  `cores` threads (`cluster.thread(node)`), one per core. `workersPerNode` is removed
  everywhere: from `engine.ts`, `sim.ts`, the workbench's settings, the docs and the
  tests, with no special handling left for it (a query that still gives it gets the
  error any unknown setting gets). The planner's `workers` is `nodes`.
- `WorkerNode` keeps its splits in arrival order and starts the oldest that is not
  running when a core is free. Each running split has its own operator instances and
  its own `SpillSink`. `WorkerMemory` has the whole node's memory as its share; a
  split whose state doesn't fit fails with `OutOfMemoryError`, the others go on.
- Partition owners, the cache of hash tables and `ReleaseBuffer` are per worker, so
  per node. A hash table two running splits need is built once: the second split
  waits for it, or uses it if it is built.
- Worker and node ids are now equal. Tests that need ids to differ use 2 cores per
  node, so that a split's thread differs from its worker. `AGENTS.md`'s rule ("2
  runners per node") says so.

### The coordinator: 2 × cores splits per worker

`Coordinator` gets `queueDepth` as a limit per worker across pipelines, set by the
simulation to `2 × cores`. `fill` counts every split queued on the worker, of every
pipeline, and gives the room to ready pipelines in the order they became ready.
`AddSplits` and the events are unchanged. The trace (`trace.ts`) and
`KostkaTrace.tla` carry the new limit and the cores.

### Prefetch

A worker prefetches the input of a split as soon as the split is queued and is not
yet running:

- **What:** the rows of the split's data file (storage read) or the pieces it reads
  (network from another node; nothing from its own node). The pieces of a build side
  it reads whole are prefetched only when the hash table isn't in the cache.
- **Where:** each prefetched part is a block held in the memory manager with a new
  hold kind, `prefetch`. When memory is short it goes to the node's disk, like a
  piece. It spills before pieces do (it is the least urgent), and a running split's
  state can push it out. A prefetched block that doesn't fit on the disk isn't kept
  (no `OutOfDiskError` for a prefetch): the split reads it when it starts, as today.
- **Time:** prefetch IO uses the node's storage, network and disk, as the running
  splits do, and the simulation charges it as its own segment (`prefetch`) on the
  worker's timeline. A split that starts with its input prefetched pays only the
  reads that are left (from the node's disk, if spilled).
- **Failures:** a prefetched piece whose node stops stays usable (the reader holds a
  copy); a piece lost before it was prefetched fails the split with `SplitFailed`
  lost, as today. When the worker's own node stops, everything prefetched is gone
  with it.
- **Release:** a split's prefetched blocks are freed when it ends, fails or is taken
  back.

### The Nodes tab

- Uses uPlot (a new dependency, agreed with the user; about 50 KB), wrapped in one
  Preact component in `nodes.tsx`. `charts.ts` keeps the data side (series per node,
  shared scales), tested without a browser; uPlot draws.
- Each node is a full-width card. Its four charts (CPU, network in and out, disk IO,
  memory and disk used) are taller than today, with a time axis in ms and a value
  axis in the series' unit (%, MB/s, MB). Scales stay shared across nodes as today.
- A cursor follows the pointer; the legend of every chart, on every node, shows each
  series' value at that time (uPlot's cursor sync). The line at the step shown stays.
- Both engines use it, since the Nodes tab is shared.

### Where the checks run

The Pi is slow and has 906 MB of RAM, so this project leans on GitHub Actions:

- An implementor runs `npm run test:changed` and the local tla tier while working,
  then pushes its task branch and lets CI run the type check, the full test tier and
  the full tla tier. It reads failures from CI's logs
  (`gh run view <id> --log-failed`) rather than running the full tier on the Pi.
- CI's `test` job is split into parallel matrix jobs (by test file group), so a
  task branch gets its answer sooner; the deploy waits for all of them.

### Failures and limits

- A node stops: its one worker is gone with every split running, queued and
  prefetched there; recovery is as today.
- Memory: one split's state failing doesn't fail the others on the worker; prefetch
  never causes `OutOfMemoryError` or `OutOfDiskError`.
- A worker never holds more than `2 × cores` splits; the worker asserts it when it
  receives `AddSplits`, the coordinator when it sends it.

### Compatibility

- Default runs (1 node, 1 core) keep their shape, but times change (prefetch), so
  `test/api/golden.test.ts`'s fixture is recorded again after checking only times
  changed. Step counts can change where a queue of 2 per pipeline became 2 in all.
- `workersPerNode` is gone: the recovery tests, `sql-vs-sqlite` configurations and
  `test/helpers/sql-cases.ts` use `cores: 2` instead.
- Stored data is untouched.

### Workbench and docs

- The Workers views show one worker per node with its running splits (one per core),
  its next splits and their prefetch state (in memory, on disk, reading).
- `README.md`: the kostka engine section (workers, the flow, assignment, memory),
  the model section (cores, `QueueDepth`, prefetch, no known bugs) and the Nodes
  tab.
- Every tutorial in `src/ui/app/tutorial.tsx` is walked through in the browser and
  updated where it says something stale (workers per node, `k` = 2 per pipeline, the
  Nodes charts, and anything else found).

## Exit criteria

1. (G1) `npm run tla` passes with `tla/KNOWN.md` listing no bug and `KNOWN` in
   `tools/tla.mjs` empty; `MCLimit` checks `Terminates` with a stop, and
   `MCLimitSafety` is gone. Checked by: CI's tla job. Tasks: 02, 03, 07.
2. (G1) The full tier has instances with workers of 2 cores, with 2 stops, and with
   a shuffle join and a `Limit` in one plan, each checking every property,
   `Terminates` included, and each within the CI budget measured in the first model
   task. Checked by: the tla matrix jobs' times on CI, in the task log. Tasks: 03.
2a. (G1) The local tier (`npm run tla`) has at least one instance with a 2-core
   worker, and each of its configurations finishes in under 5 minutes on the Pi.
   Checked by: `npm run tla` timed on the Pi, in the task log. Tasks: 03.
3. (G1) Each mutation still fails with the property it is for, and a new mutation
   that lets a third split start on a 2-core worker fails. Checked by:
   `npm run tla -- --mutations`. Tasks: 03.
4. (G1) The `Limit` case of `KNOWN.md` (3 files, a gather with enough at 2, a node
   stopped between the `SplitDone`s) gives the same rows as without the stop instead
   of "the query is stuck". Checked by: a recovery test in `test/engines/kostka/`. Tasks: 02.
5. (G2) `grep -rn workersPerNode src test README.md AGENTS.md` finds nothing, and
   kostka's list of settings (in its unknown-setting error) no longer names it.
   Checked by: the grep, and `test/engines/kostka/engine.test.ts`. Tasks: 04.
6. (G2) On 2 nodes with 2 cores each, two splits run at the same time on one worker,
   each on its own thread. Checked by: a test on the timeline's units in
   `test/engines/kostka/execution.test.ts`. Tasks: 04.
7. (G2) On 1 node with 2 cores, a broadcast join builds its hash table once, not
   once per running split. Checked by: a test on the worker's cache and metrics. Tasks: 04.
8. (G2) Every query of `sql-vs-sqlite` and the recovery tests (a node stopped at
   many steps) give SQLite's rows with 2 cores per node. Checked by: the full tier
   on CI. Tasks: 04.
9. (G3) No worker ever has more than `2 × cores` splits queued or running, across
   pipelines, at any step of the TPC-DS and recovery runs. Checked by: the worker's
   assertion, and a test that runs X1 at scale 0.01 on 2 nodes with 2 cores and
   checks every step's state. Tasks: 05.
10. (G4) With the cost model, on 2 nodes, a split's prefetch segment overlaps in time
    with another split's CPU on the same worker, and the split that started after it
    has no storage or network read for the prefetched input. Checked by: a test on
    the timeline in `test/engines/kostka/execution.test.ts`. Tasks: 06.
11. (G4) With memory too small for the next split's input, its prefetch goes to the
    node's disk, the split reads it from there, and the query gives the same rows.
    With disk too small as well, the prefetch is dropped and the query still gives
    the same rows. Checked by: tests in `test/engines/kostka/worker/`. Tasks: 06.
12. (G4) A piece prefetched before its node stops lets its split finish; a piece not
    yet prefetched fails it with `SplitFailed` lost and it runs again. Both give the
    same rows. Checked by: recovery tests, and trace validation accepts both runs. Tasks: 06, 07.
13. (G1, G4) `npm run tla -- --traces` accepts every trace, now with 2 cores per node.
    Checked by: CI's tla job. Tasks: 07.
14. (G5) The Nodes tab, on a query run on 2 nodes, shows full-width cards whose
    charts have axes; pointing at a time shows each series' value there on every
    node's charts. Checked by: a headless-Chromium check in the browser (task log),
    and tests of `charts.ts`'s data. Tasks: 08.
15. (G6) `grep -rn "workersPerNode\|k = 2\|per pipeline" README.md src/ui AGENTS.md`
    finds nothing stale, and each tutorial was walked through to its end in the
    browser after loading data. Checked by: the review and the task log. Tasks: 09.
16. The type check, `npm test` and the full tier pass. Checked by: CI. Tasks: every task.
17. CI runs the full test tier and the full tla tier as parallel matrix jobs, and the
    deploy needs every one of them. Checked by: `deploy.yml` and a CI run's jobs. Tasks: 01.

## Alternatives considered

- **One worker per core:** simple workers, but a broadcast hash table is held once per
  core, and fixed memory shares keep a big hash table from using free memory on its
  node.
- **Workers pull work (a new `NeedWork` event):** more natural flow, but a protocol
  change; the coordinator already refills on `SplitDone`, and the user chose to keep
  the protocol.
- **One prefetched split per worker in total:** on a node with several cores, only one
  core would have its next split ready.
- **Prefetch only into free memory:** simpler, but a node short on memory would get
  no overlap at all; the disk is usually faster than the network or storage.
- **D3 or Chart.js for the charts:** D3 means building axes, cursor and legend
  ourselves; Chart.js is about 4 times uPlot's size for the same line charts.

## Unreachable goals

None.

## Changes during execution

- **Ad hoc task 10 (local tier under a minute)**, run after 01 and before 02 (02 now
  depends on it): the local tier had grown to 67.8 s, and the user asked to cut wall
  time; every later task runs it or `test:changed`.
- **Ad hoc task 11 (prose line-width check)**, run after 04 and before 05 (05 now
  depends on it): overlong or unwrapped prose lines sent 03 and 04 back to their
  implementors; a check before the push and on CI catches them with no review round.
- **Task 06: a prefetch is a unit on a lane of its own**, with the usual IO segment
  kinds and a `wait:prefetch` wait, instead of a `prefetch` segment kind on the split's
  lane: the read happens on a thread of its own, so the timeline shows it where it runs.
  A prefetch makes no step.
- **Ad hoc task 12 (local tier under a minute again)**, run last: the tests tasks
  04-09 added took `npm test` to 61-66 s, over the promise in `AGENTS.md`.
