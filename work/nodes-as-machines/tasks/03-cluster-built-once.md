---
id: 03-cluster-built-once
status: approved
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

### Round 1: implementation (2026-11-29)

Commit: `e81c5d7` on branch `worktree-agent-adb9e3bfd19851845`. I rebased onto `73694e5` first.

What changed:
- `src/cluster/cluster.ts` (new): `Cluster` builds the nodes from a checked `ClusterConfig`, with their memory pools, their block stores and the data plane. It offers `node(n)`, `thread(node)` and `stop(n)`. Asking for a node that doesn't exist throws a RangeError: "there is no node 5; the cluster has nodes 0 to 1".
- `EngineStart.cluster` is now a `Cluster`, and `CompiledQuery.start()` builds it before calling `engine.start`. `EventLoop` takes the `Cluster`, and `loop.stop` calls `cluster.stop`. `History<E>` keeps, for each node, a `NodeSnapshot { node: NodeFrame, engine: E }`: the machine's frame and the engine's view of what runs on it.
- `state().nodes` is now only `Node.frame()`.
  - kostka adds `state().workers`: worker, node, status, queued, cache, pieces.
  - Spark adds `state().executors`: executor, node, slots, memory_share, failed_tasks, shuffle files, broadcasts, status, running.
- Both sims keep a `placement` (runner → node; one runner per node for now). They use it for each step's node, the touched sets and each unit's node. `stopNode` sends WorkerGone or ExecutorLost for every runner on the node.
- `ClusterInput` is `Partial<ClusterConfig>`, and `clusterConfig` refuses any key that is not a setting. `QueryOptions.cluster` also allows `workers?: unknown`. `api/query.ts` refuses it with: "the cluster setting workers is gone: give nodes for the machines, and kostka's workersPerNode setting for its workers on each node".
- Workbench:
  - The Workers and Executors tabs read runners from `state.workers` and `state.executors`, and machine numbers from `state.nodes[w.node]`. Each card also says "on node N".
  - kostka's memory strips now take the pipeline from the item's label in the UI, as Spark's already did.
  - The Cluster panel on Query state and the tutorial's `upWorkers` read `state.workers`.
- README: updated the cluster section, ExecState, `stopWorker` and the `workers` setting.
- Tests: `workers` changed to `nodes` everywhere.

Acceptance criteria:
1. `test/execution/cluster.test.ts`, "every frame in state().nodes has exactly the node frame's fields, at every step". It runs for every engine in openDatabase()'s registry, on 2 nodes, and compares against the fields of `new Cluster(config).node(0).frame()`.
2. `test/execution/cluster.test.ts`, "the toy engine, started on a Cluster, runs its units on that cluster's nodes". `test/architecture.test.ts`, "only the cluster builds nodes: no file under src/ outside src/cluster/ calls new Node(".
3. `test/engines/kostka/execution.test.ts`, "state().workers: each worker with the node it is on, and gone with its node". `test/engines/spark/execution.test.ts`, "state().executors: each executor with the node it is on and its slots, and lost with its node".
4. "stopNode on a node that does not exist names it and the nodes there are", in both engines' execution tests. Both check the exact message.
5. `test/cluster/config.test.ts`, "a query with cluster: { workers: 2 } fails, naming nodes and workersPerNode". Another test there checks that an unknown key is refused.
6. Browser run: headless chromium driven over CDP against `npm run dev`, sample data loaded on Tables, 2 nodes.
   - kostka: the Workers tab showed the same cards as before (queues, time bar, memory strip colored by pipeline, storage and network bytes). After Stop on node 1, W1 showed "gone", the query ran to done, and Query state showed "1 of 2 workers up".
   - Spark: the Executors tab showed both executors with their slots, shuffle files and memory and disk strips. After Stop on node 1, Executor 1 showed "gone" and its timeline lane was marked ✕.
7. The type check is clean, `npm test` passes 442/442 (including SQL-vs-SQLite and the loader comparisons), and `npm run build` succeeds.

Departures:
- `Cluster.thread(node)` takes no name, unlike the spec's `thread(node, name)`. As in 01, the engines' views name the lanes.
- The cluster builds the memory pools and names them after the node ("node 0 ran out of memory …"), with the default disk advice. The task's context said they would keep the engines' names ("W0", "executor 0"). Keeping those would have needed an engine-specific hook in `cluster/` that task 04 removes anyway. The advice for each hold still comes from the engine, and no test depended on the old names.
- The `workers` refusal lives in `api/query.ts`, not `cluster/config.ts`, so that `cluster/` doesn't name kostka's workers (exit criterion 1, task 04). Its test is in `test/cluster/config.test.ts`, as criterion 5 asks.

Gotchas:
- Tests used the shorthand `cluster: { workers }` (the ssb, taxi and tpcds loader tests, and kostka's "auto is 2 per worker"). A grep for `workers:` misses them.
- An interface can't be assigned to a type with an index signature, so `Partial<ClusterConfig> & Record<string, unknown>` breaks callers that pass a ClusterConfig.
- Node is at /home/pwojcik/.local/node/bin and not on PATH. `npm test` takes about 5 minutes.

*(Pasted by the orchestrator: the worktree's sandbox refused the implementor's edit of the main checkout.)*

### Round 1: review of e81c5d7..e81c5d7 (2026-11-29)

**Verdict:** Changes needed (1 blocking)

Checks, run in the worktree: the type check is clean, `npm test` passes 442 of 442,
and `npm run build` succeeds.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | node frames have only the machine's fields, both engines, every step, 2 nodes | Met, tested | `test/execution/cluster.test.ts`: "<engine>: every frame in state().nodes has exactly the node frame's fields, at every step", for every engine in the registry; it compares the keys with `Node.frame()`'s, so any field an engine adds fails it |
| 2 | `Cluster` built before the engine; sims take it; no `new Node(` outside `src/cluster/` | Met, tested | `test/execution/cluster.test.ts`: "the toy engine, started on a Cluster, runs its units on that cluster's nodes" (asserts the given cluster's nodes ran the units, and the state's nodes are its frames); `test/architecture.test.ts`: "only the cluster builds nodes: …", with a check that it sees the one in `cluster/` |
| 3 | `state().workers` / `state().executors` hold each runner with its node | Met, tested | `test/engines/kostka/execution.test.ts`: "state().workers: each worker with the node it is on, and gone with its node"; `test/engines/spark/execution.test.ts`: "state().executors: each executor with the node it is on and its slots, and lost with its node" |
| 4 | `stopNode(5)` on 2 nodes names node 5 and the nodes there are, both engines | Met, tested | "stopNode on a node that does not exist names it and the nodes there are" in both engines' execution tests; both assert the exact message |
| 5 | `cluster: { workers: 2 }` fails naming `nodes` and `workersPerNode` | Met, tested | `test/cluster/config.test.ts`: "a query with cluster: { workers: 2 } fails, naming nodes and workersPerNode" |
| 6 | Workers and Executors tabs show the same as before | Met, not tested | I ran it in headless Chromium (`npm run dev`, the sample loaded on Tables, query s1 on 2 nodes, a few steps, Stop on node 1, then run to the end), for both engines. kostka: W0 and W1 cards with queues, cache, time bar, memory strips colored by pipeline, storage and network bytes, "on node N"; after Stop, W1 is "gone" and its lane has ✕; the query finished on W0. Spark: both executors with their slot, memory and disk strips, shuffle files and bytes; after Stop, Executor 1 is "gone", its running task went back, and the query finished. No error toast. A test isn't practical for the rendering itself; the data the cards read is checked by criteria 1 and 3 |
| 7 | same rows; type check, `npm test`, build pass | Met, tested | the full suite, including `test/api/sql-vs-sqlite.test.ts`, the type check and the build, run by me |

The departures in the Log (no name for `Cluster.thread`, memory pools named after the
node, the `workers` refusal in `api/query.ts`) hold up: each keeps `cluster/` free of
engine words, which the spec's exit criterion 1 asks for, and they are recorded in the
spec's "Changes during execution".

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Cluster` (`src/cluster/cluster.ts`) | added | ✓ header says what it is and that it knows no engine | ✓ small interface, invariants stated (nodes fixed, `nodes[i].id` is i, gone is final), RangeErrors stated | partly: no test of its own; see finding 1 |
| `History<E>` / `NodeSnapshot<E>` (`src/cluster/loop.ts`) | changed | ✓ header and doc comments updated | ✓ | ✓ `test/cluster/loop.test.ts` "the history" |
| `EventLoop` (takes a `Cluster`, `stop` delegates) | changed | ✓ | ✓ the errors are now the cluster's, documented | ✓ `test/cluster/loop.test.ts` |
| `EngineStart.cluster: Cluster` | changed | ✓ | ✓ | ✓ toy engine test |
| `ExecState.nodes` (machine only) | changed | ✓ | ✓ | ✓ criterion 1 test |
| `WorkerFrame` (kostka), `ExecutorFrame` (Spark) | added | ✓ | ✓ | ✓ criterion 3 tests |
| `ClusterInput` (refuses unknown keys) | changed | ✓ | ✓ RangeError listing the settings | ✓ `test/cluster/config.test.ts` |

#### Findings

1. **Blocking**: `src/cluster/cluster.ts:31-55` (no `test/cluster/cluster.test.ts`)
   - **What:** `Cluster` is a new module of `cluster/`, but it has no test of its
     own. It is only used through the loop and the engines. So some of what it
     does is never checked: the "only node 0" wording of `node(n)`'s error (line
     47) never runs in any test. Nothing checks that the constructor refuses a
     wrong config with a RangeError, or that each node gets the config's cores,
     memory and disk, in bytes.
   - **Why:** review rule 6: every new behaviour, its branches and its error paths
     are tested. AGENTS.md also says tests mirror `src/` in `test/`, and that a
     domain or infrastructure object is unit-testable without an engine.
   - **Do:** add `test/cluster/cluster.test.ts`, with no engine. It checks that:
     - `new Cluster(clusterConfig({ nodes: 2, cores: 3, memoryMB: 1, diskMB: 2 }))`
       has 2 nodes with ids 0 and 1, and each node's `frame()` shows 3 cores and
       memory and disk capacities of 1 and 2 MB in bytes;
     - `node(5)` on 2 nodes throws a RangeError with exactly "there is no node 5;
       the cluster has nodes 0 to 1";
     - `node(1)` on 1 node throws exactly "there is no node 1; the cluster has only
       node 0";
     - `stop(1)` marks node 1 gone, and a second `stop(1)` throws "node 1 is gone
       already";
     - `thread(0)` gives a thread on node 0, and `thread(2)` on 2 nodes throws the
       same RangeError;
     - a config that `checkCluster` refuses (for example `nodes: 0` given straight
       to the constructor) throws a RangeError.
2. **Note**: `src/engines/spark/sim.ts:444` and `:500`
   - **What:** the task memory share is computed twice, in two slightly different
     ways: `Math.floor(Math.round(memoryMB·2²⁰) / slots)` in the constructor, and
     `Math.floor(memoryMB·2²⁰ / cores)` for `settings.memory_share` in `state()`.
     They agree today, because slots equal cores.
   - **Why:** this is copied logic. Tasks 04 and 06 change the share (per executor,
     then per slot), and the two copies can drift apart.
   - **Do:** optional here. Keep the share in one field, set in the constructor,
     and have `state()` read it. Otherwise task 06 should do it.
3. **Note**: `src/api/query.ts:33`
   - **What:** `QueryOptions.cluster` is typed `ClusterInput & { workers?: unknown }`,
     so the type still offers `workers` to callers, only for it to be refused at
     run time.
   - **Why:** this is fine for options that come from JSON, and the doc comment
     says why. It is only worth knowing when task 05 adds `workersPerNode`.
   - **Do:** nothing now.

### Round 2: answers to review 1 (2026-11-29)

Commit: `30b9950`.

1. **Blocking (no unit test of `Cluster`):** fixed. The new `test/cluster/cluster.test.ts` uses no engine and checks:
   - nodes 2, cores 3, memoryMB 1, diskMB 2 builds nodes with ids 0 and 1, each frame shows 3 cores and memory and disk capacities of 1 MB and 2 MB in bytes, and `plane.holder` reads from the cluster's own nodes;
   - a config that `checkCluster` refuses (`nodes: 0` given straight to the constructor) throws a RangeError;
   - `node(5)` on 2 nodes throws exactly "there is no node 5; the cluster has nodes 0 to 1", and `node(1)` on 1 node throws exactly "there is no node 1; the cluster has only node 0";
   - `thread(0)` starts a thread on node 0, and `thread(2)` on 2 nodes throws the same RangeError;
   - `stop(1)` marks node 1 gone (its frame says "gone") and leaves node 0 up; a second `stop(1)` throws "node 1 is gone already", and `stop(3)` throws the no-node error.
2. **Note (the task memory share is computed twice in Spark's sim):** done. `SparkExecution` keeps the share in one field, `memoryShare`, set in the constructor, and `state()` reads `settings.memory_share` from it. This is the value the executors actually use.
3. **Note (`QueryOptions.cluster` still offers `workers` in its type):** no change, as the review says. Task 05 can look at it when it adds `workersPerNode`.

Checks: the type check is clean, `npm test` passes 447/447, and `npm run build` succeeds.

*(Pasted by the orchestrator: the worktree's sandbox refused the implementor's edit of the main checkout.)*

### Round 2: review of e81c5d7..30b9950 (2026-11-29)

**Verdict:** Approved

Checks, run in the worktree at `30b9950`: the type check is clean, `npm test` passes
447 of 447, and `npm run build` succeeds.

#### Earlier findings

1. **Blocking (no unit test of `Cluster`):** resolved. `test/cluster/cluster.test.ts`
   uses no engine. It checks every case the review asked for: node ids and each node's
   cores, memory and disk in bytes; the RangeError for a config `checkCluster` refuses;
   the exact "nodes 0 to 1" and "only node 0" messages of `node(n)`; `thread(0)` on
   node 0 and `thread(2)`'s RangeError; `stop(1)` marks the node gone and leaves node 0
   up, a second `stop(1)` and `stop(3)` throw. It also checks that the data plane reads
   from the cluster's own nodes.
2. **Note (task memory share computed twice):** resolved. `SparkExecution.memoryShare`
   (`src/engines/spark/sim.ts:141`) is set once in the constructor, the value the
   executors are given, and `state()` reads it.
3. **Note (`QueryOptions.cluster` offers `workers` in its type):** left as is, as the
   review said. Still open for task 05.

#### Acceptance criteria

Unchanged from round 1: criteria 1 to 7 are met, with the same evidence. The new
commit touches only the Spark share field and adds the cluster test, so the browser
run of criterion 6 still holds.

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Cluster` (`src/cluster/cluster.ts`) | added | ✓ | ✓ | ✓ `test/cluster/cluster.test.ts` |

The other concepts are as in round 1.

#### Findings

None new.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-28 23:37 | 31 | 250k |
| 1 | review | 2026-11-29 00:08 | 10 | 138k |
| 2 | implement | 2026-11-29 00:41 | 7 | 12k |
| 2 | review | 2026-11-29 00:48 | 6 | 57k |
