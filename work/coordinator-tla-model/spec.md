# A TLA+ model of kostka's coordinator protocol

- **Status:** Done (2026-12-03)
- **Affects:** `tla/` (new), `tools/tla.mjs` (new), `src/engines/kostka/trace.ts` (new),
  `src/engines/kostka/sim.ts`, `test/engines/kostka/trace.test.ts` (new), `package.json`,
  `.gitignore`, `.github/workflows/deploy.yml`, `README.md`, `AGENTS.md`

## Context

kostka's engine runs a query as pipelines of splits. The coordinator
(`engines/kostka/coordinator/coordinator.ts`) and the workers talk only by commands
(`AddSplits`, `ReleaseBuffer`) and events (`SplitDone`, `SplitFailed`, and
`WorkerGone` from the infrastructure), as `protocol.ts` defines. The protocol has
many moving parts that interact:

- pipelines become ready when the pipelines they depend on are done, and their splits
  are made then: one per file, or cut from the outputs in the input buffer;
- splits are dispatched with at most `queueDepth` queued per worker and pipeline. A
  buffer split goes to the owner of its partition, and an idle worker can take over a
  partition that has not started;
- each split has an attempt number. A `SplitDone` or `SplitFailed` from an old attempt,
  or from a worker that is gone, is ignored;
- a pipeline is done when all its splits are done or skipped. Its buffer is then
  sealed, and a buffer whose readers are all done is released;
- when a worker is gone, the coordinator recovers from lineage: its queued splits go
  back to pending, its outputs are lost, and the splits that made outputs still
  needed run again, back to the scans, so done pipelines may run again. Its
  partitions move to other workers. A split reading a lost piece fails with `lost` and
  goes back to pending, blocked until the output is made again;
- a `Limit`'s gather skips the producer's pending splits once it holds enough rows.

Today this is checked by tests: results compared with SQLite, and a recovery test that
stops a node every 3 steps of 3 queries. Those tests see only the orders of events
that the deterministic simulation happens to produce. A bug that needs a rarer order
(an event from an old attempt arriving after a split ran again, or a node stopping
while a pipeline is running again) could go unseen.

TLA+ describes a system as a state and the steps that may change it. TLC, its model
checker, explores **every** order of steps of a small instance and checks properties
in each state it reaches. A model checks the design, not the code. To tie the two
together, **trace validation** has TLC check that a run of the real code (its trace) is
one of the behaviours the model allows.

## Goals

1. **G1: A TLA+ model of the protocol** in `tla/`. It models the coordinator, the
   workers, the transport and failures at the level of splits, outputs, buffers,
   partition owners and attempts, with no rows. It states the protocol's safety and
   liveness properties, and TLC checks them on small instances.
2. **G2: Trace validation.** The kostka engine can export the trace of a run.
   TLC checks that the traces of real queries, with and without stopped nodes, are
   behaviours of the model. A run of the code that the model does not allow fails
   the check, and the error names the step.
3. **G3: One separate check.** `npm run tla` runs the model checking and the trace
   validation, and nothing else. CI runs it as its own job, and a failure blocks the
   deploy. `npm test` is unchanged.
4. **G4: The model is explained and kept up to date.** `README.md` explains the model
   to a learner: what it abstracts away, its state and steps, each property and why it
   matters, how the traces tie it to the code, and how to run it. `AGENTS.md` says that a
   change to the protocol changes the model in the same change.

## Non-goals

- **No proofs.** TLC checks small instances exhaustively. TLAPS proofs for every size
  are left out.
- **No Spark-style engine.** Its driver and executors could get a model of their own
  in a later project.
- **No SQL semantics.** Whether operators compute the right rows stays with the SQLite
  comparison. The model carries tokens that stand for rows, not values.
- **Out of the model:** memory and spilling (an out-of-memory error is simply a split
  that fails), simulated time and the cost model, runtime filter keys (only their
  effect is modeled: a scan may have fewer file splits), how many rows a split holds,
  and the workbench.
- **No change to how the engine behaves.** The only changes to `src/` are the trace
  export and what the simulation needs for it. If the check finds a bug in the
  coordinator, it is only recorded (see **Bugs the check finds**). Fixing it is a
  separate project.
- No workbench changes and no tutorial.

## Design

### Where it sits

The model is outside `src/`: `tla/` is a new top-level folder, like `adr/`. The
trace export (`src/engines/kostka/trace.ts`) belongs to kostka's engine. It reads the
simulation's history and the coordinator's `QueryState`, and returns plain data. It is
infrastructure-side: the coordinator and workers do not change and know nothing of
traces. `tools/tla.mjs` is the runner, like `tools/build.mjs`.

```mermaid
flowchart LR
  subgraph tla/
    M[KostkaProtocol.tla<br/>the model]
    MC[MC*.cfg<br/>small instances]
    TV[KostkaTrace.tla<br/>trace validation]
  end
  subgraph src/engines/kostka
    SIM[sim.ts<br/>history of messages]
    TR[trace.ts<br/>exportTrace]
  end
  R[tools/tla.mjs<br/>npm run tla]
  R -->|TLC| MC --> M
  R -->|runs queries, stops nodes| SIM --> TR
  TR -->|Trace_N.tla| TV --> M
  R -->|TLC| TV
```

### The model (`tla/KostkaProtocol.tla`)

**Constants: the instance.** A plan's shape, given as constants, so that a
configuration picks small plans and trace validation gives the plan of the traced
query:

- `Workers`, and `NodeOf[w]`: the node each worker is on. Stopping a node stops all
  its workers, as in `sim.ts`.
- `Pipelines`, each with `DependsOn`, its source (files: a set of file tokens; or a
  buffer), its `WholeInputs` (buffers read whole, per partition or all of them), its
  sink (a buffer, or the result), and whether it can be skipped by a runtime filter.
- `Buffers`, each with its mode (`shuffle`, `broadcast`, `gather`), partitions,
  partitioning, producer, consumers and `Enough` (for a `Limit`, or none).
- `Part[t]`: the partition a token goes to in a shuffle, a fixed function, because
  the code's hashing is deterministic.
- `QueueDepth`, and `MaxStops`: how many nodes may stop (fewer than all the nodes in
  the checks of liveness).

**State.** It follows `coordinator/state.ts`, so names match the code:

- `workerUp[w]`;
- per pipeline: `status` (`waiting`, `running`, `done`) and its splits;
- per split: `status` (`pending`, `queued`, `done`, `skipped`, `failed`), `worker`,
  `attempt`, and what it reads (file token, or the `(split, partition)` outputs);
- per output `(split, partition)` of a buffer: `status` (`available`, `lost`,
  `released`), the worker holding it, the attempt that made it, and its tokens;
- per buffer: `status` (`empty`, `filling`, `sealed`, `released`);
- `owners[partitioning][partition]`;
- per worker: its queue of assigned splits (bounded by `QueueDepth` per pipeline);
- `inbox`: the coordinator's queue of events, in the order they were sent (FIFO, as
  the simulation's event loop delivers them), each tagged with the node that sent it;
- `result`: the tokens the result pipeline reported, by split;
- `query`: `running`, `done` or `failed`.

**Steps.** Each step is one action, as the code takes it. The coordinator's choices
(which worker gets which eligible split, how a buffer's outputs are cut into splits,
which partition an idle worker takes over) are **free in the model**: any choice the
rules allow. The code's policy (least loaded first, most bytes held first) is one of
them. This is what lets the model check every policy, and what lets trace validation
accept the code's choices.

```mermaid
stateDiagram-v2
  [*] --> pending: pipeline ready (splits made)
  pending --> queued: Dispatch (inputs available, owner or file, room in queue)
  queued --> done: SplitDone (same worker and attempt)
  queued --> pending: WorkerGone (queued there), or SplitFailed lost
  queued --> failed: SplitFailed (an error): the query fails
  done --> pending: Recover (an output it made is lost or released, and still needed)
  pending --> skipped: Enough (a Limit's gather holds enough)
```

- `Ready(p)`: its dependencies are done; its splits are made. File splits: one per
  file token, maybe fewer if `p` has a runtime filter. Buffer splits: any cut of each
  partition's non-empty outputs into groups (one group if `p` reads its buffer
  whole). Owners are given to partitions without a live owner.
- `Dispatch(p, s, w)`: `s` is pending and not blocked (every output it reads, and every
  output of the buffers it reads whole, is available), `w` is up, owns `s`'s
  partition (or `s` reads files), and has room. `s` gets `attempt + 1`.
- `Move(p, part, w)`: an idle worker takes over a partition none of whose splits went
  out yet.
- `Run(w, s)`: a worker runs the head of its queue. If every piece it reads is still
  held by a worker that is up, it sends `SplitDone` with its outputs' tokens, by
  partition. Otherwise it sends `SplitFailed` with `lost`. A run may also fail with an
  error (`SplitFailed`, not lost), standing for out of memory.
- `Receive`: the coordinator takes the head of `inbox` and handles it as `on()` does:
  events from a gone worker or an old attempt change nothing, a `SplitDone` records the
  outputs and the result's tokens, then completes the pipeline (seal, release buffers
  nobody reads, schedule) or skips splits for `Enough`.
- `StopNode(n)`: at most `MaxStops` times. The node's workers lose their queues and
  pieces, the events they sent that are still in `inbox` are dropped, and a
  `WorkerGone` per worker goes into `inbox`.
- `WorkerGone` handled: as `workerGone()` in four parts: requeue, lose outputs, move
  partitions, recover from lineage to a fixpoint (`needed()`, `recover()`).
- `Fail`: the query fails if a split failed with an error or no worker is left.

**Tokens.** A file split carries one token. A split's outputs are the tokens of what
it read as a stream (its file, or the outputs it was given), sent to partitions by
`Part`, by mode. Tokens read whole (a build side) are not passed on; the model checks
only that a split reading a buffer whole saw all of it. This is enough to state that
the dataflow loses and duplicates nothing.

**Properties.** Each is a named definition in the model, with a comment saying what
it protects:

- `TypeOK`: every variable has the shape it should.
- `NoDuplicateResult` (safety): no split of the result pipeline reports twice, and no
  token appears twice in the result.
- `ExactlyOnce` (safety): when the query is done with no `Limit`, the result holds
  every token of the scans on its stream path exactly once.
- `EnoughRows` (safety): with a `Limit`, the result holds no token twice and at least
  `Enough` tokens (or all of them).
- `ReadsAvailable` (safety): a queued split's inputs were all available when it was
  dispatched, and a done split read only outputs from their latest attempt.
- `WholeInputsComplete` (safety): a split reading a buffer whole saw every output of
  its partition.
- `ReleasedNotNeeded` (safety): a buffer is released only when all its readers are
  done; an output that is released and needed again has a done split that can make it
  again.
- `OneOwner` (safety): every partition in use has exactly one owner, and it is up
  (or the query is over).
- `QueuesBounded` (safety): no worker ever holds more than `QueueDepth` splits of one
  pipeline.
- `Terminates` (liveness, under weak fairness of every step but `StopNode` and
  error failures): if at least one node stays up, the query ends `done`; and every
  query ends `done` or `failed`.

**Instances (`tla/MC*.cfg`).** Each names its plan, workers and stops, and its size
is chosen so TLC finishes on this machine (a Raspberry Pi, 4 cores) in under
5 minutes each:

- `MCScan`: a scan into a gather, 2 workers on 2 nodes, 3 files, 1 stop.
- `MCShuffleJoin`: build and probe scans shuffled into 2 partitions sharing a
  partitioning, a join reading the build whole per partition, a gather; 2 workers,
  1 stop.
- `MCBroadcast`: a broadcast build read whole by every probe split; 2 workers, 1 stop.
- `MCLimit`: a scan into a `Limit`'s gather with `Enough`; 2 workers, 1 stop.
- `MCTwoPerNode`: `MCShuffleJoin` with 2 workers on each of 2 nodes, so worker and node
  ids differ.

### Trace validation

The simulation already keeps every message, grouped into steps, but only as text
(`LoggedMessage`). It will also keep each command and event as a value, with
nothing dropped (lost events included). `exportTrace(execution)` in `src/engines/kostka/trace.ts` returns:

- the plan's shape in the model's terms (pipelines, buffers, workers, nodes), as
  above;
- the file tokens: one per file of a scan, named by the split that read it, so a
  runtime filter that skipped a file shows as a missing token;
- one record per step of the history, in order: what happened (a split a worker ran:
  its `SplitDone` or `SplitFailed`; a node stopped; a coordinator decision: the event
  it handled and the commands it sent; the splits made, with what each reads; partition
  owners now) as the `protocol.ts` values, minus rows, metrics and piece sizes.

`tools/tla.mjs` turns each exported trace into a TLA+ module (`Trace_N.tla`, a
sequence of records, with the plan as constants), so no JSON module is needed.
`tla/KostkaTrace.tla` defines a behaviour that follows the trace one record at a time:
in each step, the model takes one of its actions, and that action's choices are the
ones the record shows. TLC checks that this behaviour exists. If no action matches,
the check fails at that record, and `tools/tla.mjs` prints its index and its text from
the history.

```mermaid
sequenceDiagram
  participant R as tools/tla.mjs
  participant E as SimExecution
  participant X as exportTrace
  participant T as TLC
  R->>E: run a query, stopping node n after k steps
  E-->>R: done (the history)
  R->>X: exportTrace(execution)
  X-->>R: plan shape + one record per step
  R->>R: write .cache/tla/traces/Trace_N.tla
  R->>T: check KostkaTrace with Trace_N
  T-->>R: the trace is a behaviour, or the first record no step matches
```

**Which traces.** The 3 queries of the recovery test in
`test/engines/kostka/execution.test.ts` (a shuffle join with aggregates, a broadcast
join with a `Limit`, a count), with 2 workers per node, each run with no stop and
with a node stopped every 3 steps. Plus one query whose runtime filter skips files.

### Running it

- `tools/tla.mjs` downloads a pinned `tla2tools.jar` (its version and SHA-256 are in
  the script) into `.cache/tla/` (ignored by git), once. It checks the checksum and
  refuses a jar that doesn't match. It needs `java` (17 or newer) on `PATH`, and
  says so, with where to get it, when it is missing.
- `npm run tla` runs every `MC*.cfg`, then the trace validation, and prints for each
  the states explored and the time. It exits non-zero on the first failure, printing
  TLC's counterexample (for the model) or the record no step matched (for a trace).
  `npm run tla -- MCLimit` runs one configuration; `--traces` runs only the traces.
- CI: a `tla` job in `deploy.yml` (with `actions/setup-java`, Temurin 21), next to
  `test`. `build` needs both.
- On this machine, Java is installed under `~/.local/java` (a Temurin JRE for
  aarch64), as Node is under `~/.local/node`. The first task does it and records it
  in `LEARNINGS.md`.

### Failures and limits

- Node stops are modeled up to `MaxStops`, and liveness assumes at least one node
  stays up. With every node gone, the property is only that the query ends `failed`.
- The model's state space grows fast with splits and workers. The instances are kept
  small on purpose. The run time per configuration is printed, and a configuration
  must finish in under 5 minutes here.
- A trace that does not match may mean a bug in the code or in the model. The README
  says how to tell: replay the trace's record in the workbench's history, and read
  the action the model expected.

### Bugs the check finds

The model follows the code as it is. When TLC finds that the code's protocol breaks
a property, nobody fixes the code in this project. The implementor:

- checks that the counterexample is a real bug of the code, not a mistake in the
  model (it must be a behaviour the code can take: say which steps of the simulation
  would produce it);
- records it in `tla/KNOWN.md`: the property, the configuration, the counterexample
  in plain words (step by step), and which code it concerns;
- lists it in `tools/tla.mjs` as an expected violation of that property in that
  configuration. `npm run tla` then passes, prints the known bug, and fails if the
  violation disappears (so a fix must also remove the entry) or if any other
  property breaks.

A trace that the model rejects because of a known bug is recorded the same way.

### Compatibility

No behaviour changes. `sim.ts` keeps each step's commands and events as values (not
only their text), which costs memory per step: the values are the same objects it
already sends, so only references are kept. `npm test` and the golden fixture are
unchanged. New: the `tla` script in `package.json`, `.cache/` in `.gitignore`, a CI
job.

### Workbench and docs

No workbench change. `README.md` gets a section, `## The model (tla/)`, after
`### Recovery`: why a model, what it leaves out, the state and steps (with the
diagram of a split's states), each property in plain words and what bug it would
catch, trace validation, how to run it and how to read a failure, and how to change
the model when the protocol changes. Layout lists `tla/` and `tools/tla.mjs`. Tests
says what `npm run tla` checks. `AGENTS.md` gets the command, and, under Code and
tests: "A change to the protocol (`engines/kostka/protocol.ts`, the coordinator or the
workers) changes the model in `tla/` in the same change, and `npm run tla` passes."

## Exit criteria

1. (G1) `npm run tla` model-checks `MCScan`, `MCShuffleJoin`, `MCBroadcast`, `MCLimit`
   and `MCTwoPerNode` with no violation of any property in **Properties** except the
   known bugs in `tla/KNOWN.md`, each in under 5 minutes on this machine. Each known
   bug names a behaviour the code can take. Checked by: running it; the output lists each
   configuration with its states and time. Tasks: 01, 02, 03.
2. (G1) Each safety property and `Terminates` catches the bug it is for: with one
   rule of the model broken at a time (accept a `SplitDone` from an old attempt;
   dispatch a blocked split; release a buffer while a reader runs; skip `Recover`;
   let a worker queue `QueueDepth + 1`; never move a gone worker's partitions), TLC
   reports a violation of the property named for it. Checked by: `tla/mutations/`, a
   copy of the model per broken rule, and `npm run tla -- --mutations`, which passes
   only when each one fails with the expected property. Tasks: 04.
3. (G2) `exportTrace` returns, for a query with a node stopped, one record per step
   of the history, with the plan's shape, the commands and events as values, and the
   splits made. Checked by: `test/engines/kostka/trace.test.ts` (in `npm test`), on
   the shuffle join with 2 workers per node and a stop, with no Java. Tasks: 05.
4. (G2) Every trace in **Which traces** is accepted by `KostkaTrace`. Checked by:
   `npm run tla -- --traces`. Tasks: 06.
5. (G2) A trace the model does not allow is rejected, naming its record: a trace of
   the shuffle join edited so that a split is dispatched while an output it reads is
   lost, and one where a `SplitDone` of an old attempt is recorded as accepted.
   Checked by: two fixtures under `tla/bad-traces/`, run by `npm run tla -- --traces`,
   which expects each to fail at the stated record. Tasks: 06.
6. (G3) `npm test` and the type check pass, `npm test` neither needs Java nor runs TLC,
   and the CI `tla` job runs `npm run tla` and blocks `build`. Checked by: the
   workflow file and a CI run. Tasks: 01.
7. (G3) Without Java, `npm run tla` exits non-zero with a message that says Java 17+
   is needed and where to get it; with a jar whose checksum differs, it refuses it.
   Checked by: running it with `PATH` lacking `java`, and with a corrupted jar in
   `.cache/tla/`. Tasks: 01.
8. (G4) `README.md` has the model's section as **Workbench and docs** describes, and
   every property in `KostkaProtocol.tla` is explained there by name; `AGENTS.md` has
   the command and the rule. Checked by: review, and a grep of each property's name
   in `README.md`. Tasks: 01, 02, 03, 04, 06.

## Alternatives considered

- **A model only, with no trace validation:** simpler, but the model would drift from
  the code without anyone noticing. The traces are what tie them together.
- **TLAPS proofs:** they hold for any size, but cost many times the effort, and a
  model that will keep changing as kostka does would need its proofs redone each time.
- **Apalache** (a symbolic model checker): good for larger instances, but it is a
  larger download, and TLC is the standard tool a learner will find in every tutorial.
- **Traces as JSON, read with the Community Modules' `Json`:** one more jar to pin.
  Writing a trace as a TLA+ module needs nothing more.
- **Model-based testing** (generate behaviours from the model, replay them on the
  coordinator): it needs a driver that forces the coordinator's choices, which today
  are a fixed policy. Trace validation checks the same link with no change to the
  coordinator.
- **Running TLC in `npm test`:** it would make every test run need Java and minutes
  more; the user chose a separate check.

## Unreachable goals

None.

## Changes during execution

- **02-buffers-owners-lineage:** `Terminates` is checked on `MCScan`, `MCScanErrors`,
  `MCBroadcast` and a new instance, `MCShuffleJoinLive` (2 build files and 1 probe file
  in one partition), not on `MCShuffleJoin` and `MCTwoPerNode`. Why: liveness checking
  made TLC 4 to 5 times slower per state on this Pi, and those two would not finish in
  5 minutes with it; `MCTwoPerNode` uses symmetry, which is not sound for liveness.
  `MCShuffleJoin` has one build file, and `MCTwoPerNode` one probe file, to fit the
  time limit. `MCBroadcast` has two build files, so a buffer read whole has more than
  one output.
- **02-buffers-owners-lineage:** `Ready` happens in the same step as the event that
  finished what a pipeline depends on, as the code does (`complete` calls `schedule`).
- **03-limit-and-filters:** TLC found a bug in the code on `MCLimit` (`Coordinator.enough`
  skips a split that `recover` put back to pending; recorded in `tla/KNOWN.md`). Since
  TLC stops at the first violation, two instances were added: `MCLimitSafety` (every
  safety property but `ReleasedNotNeeded`, no deadlock check) and `MCLimitLive` (no
  stop, every property with `Terminates`). `Terminates` with a stop is not checked on a
  plan with a `Limit` until the bug is fixed.
- **04-mutations:** the mutations override one step of the model each from their
  configuration (`Step <- MutStep`), with no copy of the model; `OldAttempt` also lets
  a stopped node's events arrive, since the simulation loses them.
- **05-trace-export:** the criterion's run stops node 1 after 40 calls of `step()`,
  not 10: a stop after 10 gives no `SplitFailed`.
- **06-trace-validation:** traces showed two behaviours of the code the model lacked,
  both correct: the coordinator acts between one node's `WorkerGone` events
  (`MidStop`), and a worker keeps the hash tables of build sides it read (`cache`).
  A trace is rejected at the step after the last one TLC took (it prints each), not
  by `ENABLED`. The bad traces use a stop after 36 steps, not 30.
