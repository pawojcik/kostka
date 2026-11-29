---
id: 06-spark-executors-and-slots
status: approved
depends_on: [04-engine-memory-managers]
origin: planned
---

# 06: Spark places executors on nodes, each with its own number of slots

## Goal

Spark's settings `executorsPerNode` (1 to 8, default 1) and `slotsPerExecutor` (1 to
64, default: the node's cores) place executors in turn on the nodes (executor *e* on
node `e % nodes`), each with one thread per slot and a memory share of `node memory /
executors on the node`; a task's share is its executor's divided by its slots. The
default shuffle partitions are the number of slots. Stopping a node loses every
executor on it. Serves **G2** (and the Spark part of **G4**).

## Context

- Spec: **Design → Placement and memory, in each engine** (the Spark bullet and
  "Memory managers"), **Failures and limits**, **Workbench and docs** (Options).
- Today `src/engines/spark/sim.ts` makes one `Executor` per node with `cluster.cores`
  slots and a share of `capacity / cores`; the driver gets `executors: cluster.nodes,
  slots: cluster.cores`. `sparkPartitions(settings, q.cluster.nodes, q.cluster.cores)`
  in `src/engines/spark/engine.ts` sets the default partitions. Settings are checked
  in `sparkSettings`. `TaskMemory`'s advice says "memory / cores".
- Executor ids and node ids differ from now on: a shuffle file's location names its
  executor and that executor's node.
- The workbench's Options get "Executors per node" and "Slots per executor" for
  Spark. The Spark tutorial's "Two cores per node" step is rewritten for slots
  (`src/ui/app/tutorial.tsx`).

## Acceptance criteria

1. Spark with `executorsPerNode: 2` and `slotsPerExecutor: 3` on 2 nodes of 2 cores
   has 4 executors with 3 slots each (12 slots), and its default shuffle partitions
   are 24 (2 per slot); with the defaults on 2 nodes of 4 cores it has 2 executors of
   4 slots (16 shuffle partitions). Results equal
   SQLite's. Checked by: a test in `test/engines/spark/`, and the configurations
   added to `test/api/sql-vs-sqlite.test.ts`.
2. Stopping a node with 2 Spark executors on it gives the driver an `ExecutorLost`
   for each, and the query returns the same rows as without the failure, when the
   node is stopped at any of many steps. Checked by: a recovery test in
   `test/engines/spark/`.
3. On a node of 4 MB with 2 executors of 4 slots, a task may hold at most 0.5 MB:
   more fails with `OutOfMemoryError` whose advice names executors and slots, not
   cores. Checked by: a test in `test/engines/spark/`.
4. With 6 slots on a node of 2 cores, tasks wait for a core (`wait:cpu` segments),
   and the query's result is unchanged. Checked by: a test in `test/engines/spark/`.
5. `executorsPerNode` outside 1 to 8 or `slotsPerExecutor` outside 1 to 64, or not
   integers, fail with an error that says the range. Checked by: a test in
   `test/engines/spark/`.
6. The Options show Executors per node and Slots per executor for Spark, and the
   tutorial's slots steps work as written. Checked by: a run in the browser, going
   through the Spark tutorial.
7. `README.md`'s Spark section describes the two settings and the memory shares.
   Checked by: reading it.
8. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

### Round 1: implementation (2026-11-29)

Commit: `2696656` on branch `worktree-agent-acd4198c7a28d5b1b` (worktree
`/home/pwojcik/kostka/.claude/worktrees/agent-acd4198c7a28d5b1b`).

**Assumptions checked.**
- The worktree branch had been made from `1b72c9f`, before tasks 01 to 05 were merged
  (`git log main` showed `b4b0dab ... 05 ... approved`). It had no commits of its own,
  so I reset it to `main` before starting. The base then passed the type check and
  `npm test` (468 tests).
- The rest held as written: `sim.ts` made one executor per node with `config.cores`
  slots; `sparkPartitions(settings, nodes, cores)`; `TaskMemory`'s advice said "memory
  / cores"; `MapStatus` had only `node`, and `Executor` used its own id as that node.

**Criterion changed.** Criterion 1 said "its default shuffle partitions are 12" for 12
slots. Today's "auto" is 2 per core (`nodes × cores × 2`, `engine.ts`; the tutorial's
"8 partitions (2 per core)"), and the spec says the default is the number of slots
"as it is nodes × cores today", that is, the same formula with slots in place of
cores. I kept 2 per slot, as task 05 kept kostka's 2 per worker, so the defaults
behave as before. New wording for criterion 1: "Spark with `executorsPerNode: 2` and
`slotsPerExecutor: 3` on 2 nodes of 2 cores has 4 executors with 3 slots each (12
slots), and its default shuffle partitions are 24 (2 per slot); with the defaults on 2
nodes of 4 cores it has 2 executors of 4 slots (16 shuffle partitions). Results equal
SQLite's. ..."

**Design.**
- `SparkSettings` gets `executorsPerNode` (1 to 8, default 1) and `slotsPerExecutor`
  (1 to 64 or `"auto"`, the node's cores; default `"auto"`). `sparkPlacement(settings,
  nodes, cores)` resolves them to `{ executors, slotsPerExecutor }`, and
  `sparkPartitions(settings, placement)` makes "auto" 2 per slot. The engine passes the
  placement to `SparkExecution`.
- `sim.ts` puts executor *e* on node `e % nodes`, starts a thread of that node for each
  slot, and gives each executor `floor(node memory / executorsPerNode)`. The executor
  already divides its share by its slots for a task.
- A shuffle file's location names its executor and its node: `MapStatus` has
  `executor` and `node`; `FetchFailure` has `at: { executor, node } | null` (it was
  `node`). The tracker loses files by executor (`lostWith(executor)`), because each
  ExecutorLost names one executor. `Executor` takes its `node`, and a reduce task
  fetches over the network only from another node: a file that another executor on
  the same node wrote is read from the disk.
- Units and executor frames carry `executor`, `slot` and `thread` (the slot's thread
  on the node), so the timeline names each lane "executor e · slot s". The state's
  `settings` gain `executors`, `slots_per_executor` and `executor_memory`.
- The advice in `TaskMemory` (`TASK_MEMORY_ADVICE`) and in `HashAggregate`'s error now
  names executors per node and slots per executor.
- Workbench: the Options get "executors per node" and "slots per executor" (Spark).
  The summary line shows "N executors × M slots", and "auto" partitions are computed
  from the slots. Spark's `nodeName` is now "node n", as kostka's is: a node is no
  longer one executor. The Executors cards count each executor's own tasks and time
  (from the units) instead of its node's, and show its memory share as node memory /
  executors.

**A bug found and fixed.** `sim.ts` sent an executor's events into the loop as if from
the node numbered like the executor. With one executor per node that did no harm.
With 2 executors per node, stopping a node dropped the wrong undelivered events, and
the driver later got the end of one task twice ("task 2.0 in stage 0.0 ended twice").
Now it sends them from `e.node`.

**Criteria.**
1. `test/engines/spark/execution.test.ts`: "executorsPerNode 2 and slotsPerExecutor 3
   on 2 nodes of 2 cores: ..." and "the defaults on 2 nodes of 4 cores: ..." (placement,
   threads, 24 and 16 partitions, rows equal SQLite's). `test/helpers/sql-cases.ts`
   adds both placements to `SPARK_CONFIGS`, which `test/api/sql-vs-sqlite.test.ts` and
   the stage-barrier test use.
2. "a node stopped with 2 executors on it, at any of many steps: an ExecutorLost for
   each, and the same rows" (about 24 stop points). It checks the two ExecutorLost
   messages, the rows, and that a stage was resubmitted in some run.
3. "a node of 4 MB with 2 executors of 4 slots: an executor may hold 2 MB, a task 0.5
   MB; more fails, naming executors and slots". It checks the shares, the 512 KB in
   the error, the advice, and that "cores" is not in it; with 1 executor the same
   query fits in 1 MB. `test/engines/spark/executor/memory.test.ts` also checks
   `TASK_MEMORY_ADVICE`.
4. "6 slots on a node of 2 cores: tasks wait for a core, at most 2 do CPU work at once,
   and the result is the same".
5. `test/engines/spark/planner.test.ts`: "executorsPerNode is a whole number from 1 to
   8, slotsPerExecutor one from 1 to 64 or "auto"". It covers values out of range,
   fractions and strings, checks the exact messages, and also goes through
   `db.compile(...).start()`.
6. Checked in headless Chromium, driven over the DevTools protocol (the Chrome
   extension was not available). I went through all 30 steps of the Spark tutorial.
   "Two slots per executor" moved on once Slots per executor was 2. The Executors
   timeline then had the lanes "executor 0 · slot 0/1" and "executor 1 · slot 0/1",
   with wait-cpu, wait-network and wait-disk hatching. Stopping a node in the last
   stage gave ExecutorLost, FetchFailed ("shuffle 0, map 1 was on executor 1 (node
   1), which is gone") and StageResubmitted. Then I set Executors per node to 2 and
   Slots per executor to 3. The summary said "4 executors × 3 slots, ... 24 shuffle
   partitions", and the timeline had 12 lanes (executors 0 and 2 on node 0, 1 and 3
   on node 1). Each card showed its node, "1.0 MB (the node's 2.0 MB / 2 executors)",
   and 341 KB per task.
7. README: in the Spark section, the settings paragraph, a new "Placement" part
   (numbering, memory shares with the 4 MB example, more slots than cores, a stopped
   node), and the executor, recovery, ExecutorLost and `sim.ts` parts. Also the
   cluster settings, the workbench options, the tutorial summary and the tests
   section.
8. The type check, `npm test` (476 tests, all pass) and `npm run build` pass.

**Departures from the design.** None besides the criterion change above.
`FetchFailure.node` became `at: { executor, node }`, so either both are known or
neither is.

**Gotchas.**
- The worktree was made from an old commit, not from `main` with 01 to 05 merged.
- The Spark sim passed the executor id where the event loop wants the sending node
  (`loop.send(at, from, ...)`). This only showed up with several executors per node,
  as a "task ended twice" internal error after a stop.
- A fresh shell has no `node` or `npx` on PATH: Node is in
  `/home/pwojcik/.local/node/bin`.
- `npm test` takes 5 to 9 minutes on this machine.
- The worktree isolation guard refuses edits to the task file in the main checkout,
  so this Log entry could not be written there by the implementor.

### Round 1: review of 2696656..2696656 (2026-11-29)

**Verdict:** Changes needed (1 blocking)

Checks in the worktree: the type check passes, `npm run build` passes, `npm test`
passes (476 tests, 0 failed).

**Criterion 1 changed** (12 to 24 default partitions): the reason holds. "auto" has
always been 2 per core (`nodes × cores × 2`). Task 05 kept kostka's 2 per worker the
same way. The new wording still shows the goal: the default comes from the slots, not
the cores. The spec's exit criterion 5 still says 12. The orchestrator should note this
under "Changes during execution", as was done for 05.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | 2×3 on 2 nodes of 2 cores: 4 executors, 12 slots, 24 partitions; defaults on 4 cores: 2×4, 16; SQLite's rows | Met, tested | `test/engines/spark/execution.test.ts`: "executorsPerNode 2 and slotsPerExecutor 3 on 2 nodes of 2 cores: …" and "the defaults on 2 nodes of 4 cores: …"; `test/helpers/sql-cases.ts` `SPARK_CONFIGS` (used by `test/api/sql-vs-sqlite.test.ts`) |
| 2 | a node with 2 executors stopped at many steps: an ExecutorLost for each, the same rows | Met, tested | `execution.test.ts`: "a node stopped with 2 executors on it, at any of many steps: …" (at least 10 stop points, both nodes, the two ExecutorLost messages checked, and a resubmit seen) |
| 3 | 4 MB node, 2 executors of 4 slots: 0.5 MB per task; the OOM advice names executors and slots, not cores | Met, tested | `execution.test.ts`: "a node of 4 MB with 2 executors of 4 slots: …"; `test/engines/spark/executor/memory.test.ts` checks `TASK_MEMORY_ADVICE` |
| 4 | 6 slots on 2 cores: `wait:cpu`, the same result | Met, tested | `execution.test.ts`: "6 slots on a node of 2 cores: …" (also checks at most 2 CPU segments overlap) |
| 5 | settings out of range or not whole numbers fail, and the error names the range | Met, tested | `test/engines/spark/planner.test.ts`: "executorsPerNode is a whole number from 1 to 8, slotsPerExecutor one from 1 to 64 or "auto"" |
| 6 | Options and the tutorial's slots steps in the browser | Met, not tested | The implementor drove headless Chromium through the 30 steps of the Spark tutorial. I did not repeat that run. The code matches what they report: the `slots-per-executor` tour target exists, and the step checks `options.spark.slotsPerExecutor === 2`. A test isn't practical, because the tutorial is a guided walk through the UI. |
| 7 | README's Spark section: the two settings and the memory shares | Met | `README.md` lines 848–918: the settings, a "Placement" part with the 4 MB example, more slots than cores, and a node stopped |
| 8 | the same rows; the type check, `npm test` and the build pass | Met, tested | run by me, see above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `SparkPlacement`, `sparkPlacement`, `sparkPartitions` (`engine.ts`) | added / changed | ✓ (header and doc comments) | the invariant isn't stated: finding 2 | indirectly, through `execution.test.ts` |
| `SparkSettings.executorsPerNode` / `slotsPerExecutor` | added | ✓ | ✓ typed `KostkaError` with the range | ✓ `planner.test.ts` |
| `MapStatus` (`executor` + `node`) | changed | ✓ (doc says which field is used for what) | ✓ | ✓ `executor.test.ts` |
| `FetchFailure.at` | changed | ✓ | ✓ (both are known, or neither) | ✓ `executor.test.ts`: "a shuffle file gone with its executor …" |
| `MapOutputTracker.lostWith(executor)` | changed | ✓ | ✓ | does not tell an executor from a node: finding 1 |
| `Executor.node`, a local read of another executor's file | added | ✓ (header) | ✓ | ✓ `executor.test.ts`: "a reduce task reads a shuffle file another executor on its own node wrote, with no network" |
| `TASK_MEMORY_ADVICE` | added | ✓ | ✓ | ✓ `memory.test.ts` |

#### Findings

1. **Blocking**: `test/engines/spark/driver.test.ts:27` and `:79` (the MapOutputTracker test)
   - **What:** `lostWith` now loses the files that one *executor* wrote, not the files
     on one node. But the test helper `status(executor, n)` always sets
     `node: executor`, so no test can tell the two apart. I changed
     `src/engines/spark/driver/map-output-tracker.ts:60` to
     `o.status.node === executor`. All 30 tests in `driver.test.ts` and
     `execution.test.ts` still passed. The recovery test can't catch it either,
     because a stopped node loses all of its executors anyway.
   - **Why:** every new or changed behaviour is tested (review-task §6). This is the
     changed contract of a domain object.
   - **Do:** in the MapOutputTracker test, register outputs from two executors on the
     same node, for example `{ executor: 0, node: 0 }` and `{ executor: 2, node: 0 }`,
     plus one from `{ executor: 1, node: 1 }`. Assert that `lostWith(2, seq)` loses
     only executor 2's map, and that executor 0's map stays available. To do that,
     give `status` a separate `node` argument (or add a second helper).
2. **Should fix**: `src/engines/spark/engine.ts:119-123` (`SparkPlacement`)
   - **What:** the interface doesn't say what is always true of it: `executors` is a
     multiple of the nodes (`nodes × executorsPerNode`), and executor *e* is on node
     `e % nodes`. `sim.ts:519` relies on the first fact and throws an internal error if
     it is false.
   - **Do:** add those two facts to its doc comment, or store `executorsPerNode` in the
     placement instead of the total, so that the invariant can't be broken.
3. **Note**: `src/engines/spark/physical/operators/sort.ts:4` and
   `test/engines/spark/executor.test.ts:5`: the rewrapped comment lines are longer
   than the lines around them. Wrap them like the rest of the file.
4. **Note**: `work/nodes-as-machines/spec.md` exit criterion 5 still says "12" default
   partitions. Record the change of criterion 1 under "Changes during execution".

### Round 2: answers to review 1

Commit: `869c518` (on top of `2696656`).

1. **Blocking, fixed.** In `test/engines/spark/driver.test.ts`, the helper is now
   `status(executor, n, node = executor)`. A new test, "an executor lost loses only
   the files it wrote, not those of another executor on its node", registers files
   from executors 0 and 2 on node 0 and from executor 1 on node 1. `lostWith(2)`
   loses only executor 2's map, and executor 0's map stays available. Then
   `lostWith(0)` loses executor 0's map too. I tried the reviewer's mutation
   (`o.status.node === executor` in `map-output-tracker.ts`): the new test fails
   with it, and passes without it.
2. **Should fix, fixed.** `SparkPlacement` now stores `nodes`, `executorsPerNode` and
   `slotsPerExecutor`, plus `executors` (= nodes × executorsPerNode), which
   `sparkPlacement` sets. So the executors always fill the nodes evenly. Its doc
   comment states the invariant and the numbering (executor e is on node
   `e % nodes`). `sim.ts` no longer divides `executors` by the nodes: it uses
   `executorsPerNode` for the memory share and `placement.nodes` for the numbering.
   It checks only that the placement was made for this cluster's node count.
3. **Note, fixed.** The comment lines in `src/engines/spark/physical/operators/sort.ts`
   and `test/engines/spark/executor.test.ts` are wrapped like the rest of each file.
4. **Note:** done by the orchestrator (spec exit criterion 5, Changes during
   execution).

Checks: the type check, `npm run build`, and `npm test` (477 tests, all pass).

### Round 2: review of 2696656..869c518 (2026-11-29)

**Verdict:** Approved

Checks in the worktree: the type check passes, `npm test` passes (477 tests, 0
failed), `npm run build` passes.

#### Earlier findings

1. **Resolved.** `test/engines/spark/driver.test.ts`: "an executor lost loses only the
   files it wrote, not those of another executor on its node" registers files from
   executors 0 and 2 on node 0 and executor 1 on node 1. I made the same mutation as
   in round 1 (`o.status.node === executor` in `map-output-tracker.ts`): the new test
   fails with it, and passes without it.
2. **Resolved.** `SparkPlacement` (`src/engines/spark/engine.ts:36-52`) now stores
   `nodes`, `executorsPerNode`, `slotsPerExecutor` and `executors`, and its doc
   comment states the invariant (`executors = nodes × executorsPerNode`, executor e
   on node `e % nodes`). `sim.ts` uses `executorsPerNode` for the memory share, and
   checks only that the placement was made for this cluster's node count.
3. **Mostly resolved.** `test/engines/spark/executor.test.ts` is rewrapped. In
   `src/engines/spark/physical/operators/sort.ts:6` one header line is still 124
   characters long: see finding 5.
4. **Resolved.** The spec's "Changes during execution" records the change for 06.

#### Acceptance criteria

The same as in round 1: criteria 1 to 5 and 8 are met and tested, 6 is met by the
implementor's browser run (a test isn't practical for a guided walk through the UI),
and 7 is met by the README. The changes since round 1 don't touch what they check,
and the full test run still passes.

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `SparkPlacement` | changed | ✓ | ✓ invariant stated, and held by construction | through `execution.test.ts` |
| `MapOutputTracker.lostWith(executor)` | changed | ✓ | ✓ | ✓ `driver.test.ts` (new test, catches the mutation) |

#### Findings

5. **Note**: `src/engines/spark/physical/operators/sort.ts:6`
   - **What:** the header line "local disk (Spark's external sorter). At the end it
     reads the spilled runs back and merges them k-way with the rows still" is 124
     characters, longer than the lines around it.
   - **Do:** wrap it at about 88 characters, like lines 3 to 5.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-29 09:33 | 30 | 252k |
| 1 | review | 2026-11-29 10:04 | 8 | 117k |
| 2 | implement | 2026-11-29 10:12 | 9 | 13k |
| 2 | review | 2026-11-29 10:21 | 6 | 62k |
