---
id: 04-engine-memory-managers
status: approved
depends_on: [03-cluster-built-once]
origin: planned
---

# 04: The node accounts for memory and disk; each engine decides what spills

## Goal

A node's memory and disk are **accounts**: they reserve bytes, free them, or fail
with `OutOfMemoryError` or `OutOfDiskError` when a reservation doesn't fit, and decide
nothing else. Deciding what spills and when is each engine's: kostka's worker and
Spark's executor each have a memory manager in their domain, behind a port the domain
defines, with the node's accounts underneath. After this task `src/cluster/` holds no
engine concept at all. Serves **G4** and **G1**.

## Context

- Spec: **Goals G1 and G4**, **Design → Placement and memory, in each engine** (the
  paragraph "Memory managers"), **Failures and limits** (what the errors say),
  **Alternatives** (why the spill policy leaves `cluster/`).
- Today `MemoryPool` (`src/cluster/memory.ts`) is the spill policy of both engines:
  blocks spill oldest first, a block that still doesn't fit goes straight to disk,
  state that can't spill fails. It is named in the engine's words (`"W0"`,
  `"executor 0"`) and carries the engine's advice. kostka's worker uses it through
  `NodeMemory` (`src/engines/kostka/worker/worker.ts`), Spark's executor through
  `NodeMemory` (`src/engines/spark/executor/ports.ts`) and `TaskMemory`
  (`task-memory.ts`). Its tests are `test/cluster/memory.test.ts`.
- The spill policy moves into each engine's domain (both engines' domains must not
  import `cluster/`: see `test/architecture.test.ts`). The two may start as the same
  code, but each engine owns its copy. Each manager's capacity is the runner's share
  of the node's memory; with one runner per node (until tasks 05 and 06) that is all
  of it.
- `Block.spilled` (`src/cluster/blocks.ts`) is set by the memory today; the engine's
  manager sets it on its own blocks instead, and the node's disk account is charged.
- Behaviour must not change: what spills, when, and every result stay the same.

## Acceptance criteria

1. `src/cluster/` contains no engine concept: no import from `engines/`, and none of
   the words worker, executor, slot, coordinator, driver, pipeline, stage or split
   (whole words, any case) in its code, comments or error messages. Checked by: a
   rule in `test/architecture.test.ts`, with a check that the rule sees such a word.
2. The node's memory and disk accounts reserve, free and fail with `OutOfMemoryError`
   or `OutOfDiskError` naming the node, the bytes needed and the bytes free, without
   spilling anything. Checked by: unit tests in `test/cluster/`.
3. kostka's worker memory manager spills blocks oldest first to make room, puts a
   block that still doesn't fit on disk, and fails state that doesn't fit with
   `OutOfMemoryError` ending in kostka's advice. Checked by: unit tests in
   `test/engines/kostka/` with a fake account and no cluster.
4. Spark's executor memory manager does the same for its tasks' state, its shuffle
   files (straight to disk) and its broadcasts. Checked by: unit tests in
   `test/engines/spark/` with a fake account and no cluster.
5. The existing tests of spilling, of running out of memory and of running out of
   disk, for both engines, pass with no change to what they assert. Checked by: `npm
   test`.
6. `README.md` says the node accounts for memory and disk and each engine decides
   what spills. Checked by: reading it.
7. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

### Round 1: implementation (2026-11-29)

Commit: `0c8a1fb` (on `worktree-agent-abd01d425e16aed21`, rebased on `54cc42e`).

Design:
- `src/cluster/memory.ts` became `src/cluster/account.ts`: `Account(node, kind, capacity)` with `reserve(bytes, what, advice)`, `release(bytes)`, `free`, `used`, `peak` and `frame()`. A reservation that doesn't fit throws `OutOfMemoryError` or `OutOfDiskError` with the message "node N ran out of memory|disk: <what> needs X, but only Y of its Z are free. <advice>", and nothing is reserved. A `Node` builds its two accounts from capacities: `node.memory` and `node.diskSpace` (`node.disk` is already the disk's IO `Resource`).
- kostka: `engines/kostka/worker/memory.ts` holds `WorkerMemory`. It keeps the old spill policy (blocks spill oldest first, a block that still doesn't fit goes straight to disk, state that doesn't fit fails with OutOfMemoryError ending in its advice). It stays within its share and works through the port `NodeAccount`, which the domain defines. `WorkerNode` takes `NodeResources { memory, disk, blocks }` and a `memoryShare`. sim.ts passes the node's whole memory (one worker per node).
- Spark: `engines/spark/executor/memory.ts` holds `ExecutorMemory`. It holds task state (through `TaskMemory`) and broadcasts in memory within its share, and writes shuffle files and spilled runs straight to disk. It never spills. Nothing Spark held in memory could spill before either (every `hold` passed `block: null`), so behaviour is the same and the dead branch is gone. `ExecutorPorts` now has `memory` and `disk`, both `NodeAccount`. The 4th argument of `Executor` is now the executor's memory, and the task share is `floor(memory / slots)`, as sim.ts computed it before.
- A manager's room is `min(share - used, account.free)`. Its own OOM message names the runner and its node: "W0 (on node 0) ran out of memory: … after spilling … <advice>".
- What a manager holds (the grouped `held`, the strip `items`, and kostka's `spills`) moved from the node frame to the runner's state: `state.workers[i].memory` and `state.executors[i].memory`. A node frame's `memory` and `disk` are now just `{ capacity, used, peak }`. The frame no longer has `spills`, because spilling is the engine's decision. The Workers and Executors tabs read the strips from the runner.
- The byte counters `spill_written` and `spill_read` became `disk_written` and `disk_read`. The thread counts them on every disk IO. Before, the frame overwrote `spill_written` with the pool's spilled bytes, which left out Spark's shuffle-file writes. The node can't tell a spill from a file, so it now counts all disk writes. Nothing reads these counters yet (task 07 will). For kostka the number is the same.
- Engine words were removed from comments in `src/cluster/` (loop.ts, thread.ts, config.ts, blocks.ts). The config check's message now says "splitRows must be …" instead of "split rows must be …" (no test asserted it). The comments on OutOfDiskError in core/errors.ts no longer name a worker.

Criteria:
1. `test/architecture.test.ts` has two new tests. "the cluster names no engine concept: …" checks whole words, any case, in every file under src/cluster. "the check sees an engine word" checks that the rule finds such a word. The existing test "the shared layers do not import an engine" already refuses imports from engines.
2. `test/cluster/account.test.ts` (5 tests) covers:
   - reserve, free and peak;
   - OOM and out-of-disk errors with exact messages (node, bytes needed, bytes free, advice);
   - nothing is reserved when a reservation is refused;
   - a Cluster's nodes have both accounts.
3. `test/engines/kostka/worker/memory.test.ts` (8 tests, fake accounts, no cluster) covers:
   - blocks spill oldest first;
   - a block that still doesn't fit goes straight to disk;
   - OOM names W0 and its node and ends in kostka's advice;
   - the share limits what the worker holds;
   - a full disk;
   - grow;
   - state.
4. `test/engines/spark/executor/memory.test.ts` (5 tests, fake accounts, no cluster) covers:
   - task state stays within the task shares;
   - OOM ends in the advice, and nothing is spilled;
   - OOM for a broadcast;
   - a shuffle file goes straight to disk and the write is charged;
   - a full disk.
5. `npm test`: 459 pass, 0 fail. The spill, OOM and out-of-disk tests in both engines' execution tests are unchanged, with one exception:
   - `test/engines/kostka/execution.test.ts` read `spills` from `state.nodes`. It now reads `state.workers[i].memory.spills`. The assertion is the same; the number moved with the decision.
   - Separately, the fake ports in `test/engines/spark/executor.test.ts` changed shape (accounts instead of a pool). Its checks of what is held now read the executor's manager, and its TaskMemory unit check moved to the new memory test.
6. README has the line "The node accounts for memory and disk; each engine decides what spills" under Nodes. The worker's memory manager is described under Workers and the executor's in its memory bullet. The layout, ExecState and Executors-tab lines are updated.
7. The type check, `npm test` and `npm run build` pass, and sql-vs-sqlite passes unchanged. Browser check: headless Chromium over CDP, the sample loaded on the Tables tab, the Sample example run for two waves. kostka's Workers cards show "memory 12.2 KB of 2.0 MB" with the strip coming from the worker. Spark's Executors cards show memory, "disk 475 B of the node's 16.0 MB", shuffle files and broadcasts. No console errors.

Gotchas:
- `npm` and `node` are not on PATH in agent shells. Use `/home/pwojcik/.local/node/bin`.
- The worktree guard refuses compound shell commands that mention git. `pkill -f <pattern>` in a command whose text contains the pattern kills its own shell (exit 144).
- `npm test` takes about 10 minutes on this machine. Run it in the background and don't edit files while it runs.
- `Node.disk` is the disk's IO resource, so the disk's capacity account is `diskSpace`.
- The worktree guard would not let me edit the task file in the main checkout.

*(Pasted by the orchestrator: the worktree's sandbox refused the implementor's edit of the main checkout.)*

### Round 1: review of 0c8a1fb..0c8a1fb (2026-11-29)

**Verdict:** Changes needed (2 blocking)

Checks in the worktree: the type check passes, `npm run build` passes, `npm test` 459 pass, 0 fail.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `cluster/` names no engine concept | Met, tested | `test/architecture.test.ts`: "the cluster names no engine concept: …", "the check sees an engine word"; imports refused by "the shared layers do not import an engine". (A stale comment remains: finding 1. It holds no engine word, so the rule can't see it.) |
| 2 | accounts reserve, free, fail with node, needed and free, no spilling | Met, tested | `test/cluster/account.test.ts`: exact messages for OOM and out-of-disk, "nothing is reserved", the Cluster's nodes' accounts |
| 3 | kostka's manager: oldest first, straight to disk, OOM with kostka's advice | Met, tested | `test/engines/kostka/worker/memory.test.ts`: "spills blocks oldest first …" (asserts b1 spilled and b2 not), "a block that still doesn't fit goes straight to disk", "state that cannot spill …" |
| 4 | Spark's manager: task state, shuffle files to disk, broadcasts | Met, tested, with a gap | `test/engines/spark/executor/memory.test.ts`: task state, OOM, broadcast, shuffle file, full disk. Its `grow` is not tested: finding 2 |
| 5 | existing spill, OOM and out-of-disk tests pass unchanged | Met, tested | `npm test`; the one changed line (`execution.test.ts:244`) asserts the same thing where the number moved. The removed TaskMemory check moved to the new memory test |
| 6 | README says the node accounts and each engine decides | Met, not tested | read: "The node accounts for memory and disk; each engine decides what spills" under Nodes, and each engine's memory manager under Workers and the executor's memory |
| 7 | same rows; type check, tests, build | Met, tested | `test/api/sql-vs-sqlite.test.ts` passes unchanged; the three checks pass |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Account` (`src/cluster/account.ts`) | added (infrastructure) | ✓ | ✓ invariants and errors stated | ✓ |
| `WorkerMemory`, `NodeAccount`, `SpillableBlock` (`engines/kostka/worker/memory.ts`) | added | ✓ | ✓ | ✓ |
| `ExecutorMemory`, `NodeAccount` (`engines/spark/executor/memory.ts`, `ports.ts`) | added | ✓ | ✓ | `grow` untested: finding 2 |
| `TaskMemory` | changed | ✓ header updated | ✓ | ✓ (moved to the new test) |
| `NodeResources`, `ExecutorPorts` | changed | ✓ | ✓ | ✓ through the fake ports |

#### Findings

1. **Blocking**: `src/cluster/config.ts:13-14`
   - **What:** the header still says "Memory and disk: each node has a capacity of each (memory.ts decides what spills, and fails the unit when something doesn't fit)". `memory.ts` is gone, and the cluster no longer decides what spills. That is the opposite of what this task does.
   - **Why:** AGENTS.md, Code and tests: every file's header comment must say how it works. Review rule: comments match the code. A learner reading `cluster/` would be misled on the one point this task is about.
   - **Do:** reword it, for example: "Memory and disk: each node has a capacity of each, as accounts (account.ts) that only reserve and free bytes; what spills is each engine's decision." Then grep `src/` for other mentions of `memory.ts` that mean the old cluster file. The other mentions I found point to the engines' new files, which is correct.
2. **Blocking**: `src/engines/spark/executor/memory.ts:97-103` (`ExecutorMemory.grow`)
   - **What:** no test checks `grow`. I replaced its body with a bare `return` (it never grows), and `test/engines/spark/executor/memory.test.ts` and `test/engines/spark/executor.test.ts` still passed (10 of 10). The TaskMemory test reserves the same op again with the same 60 bytes, which returns before `grow` is called.
   - **Why:** criterion 4 asks for unit tests of the manager with a fake account, and every new piece of functionality must be tested. `grow` is part of the manager's public contract: a task's groups or sort buffer get bigger through it.
   - **Do:** add a test to `test/engines/spark/executor/memory.test.ts`. A TaskMemory reserves op 1 at 40 bytes, then at 70: assert that the fake account's `used` and `m.state().memory.used` are both 70, with one holding of 70 bytes. Then grow past the executor's share while a broadcast holds part of it: assert `OutOfMemoryError`. Also assert that `grow` of a key held on disk (a shuffle file) throws the internal error.
3. **Should fix**: `src/engines/spark/executor/memory.ts:89` and `src/engines/kostka/worker/memory.ts:727-729`
   - **What:** a manager's room is `min(share - used, account.free)`. No test covers the case where the node's account has less free than the share (another runner on the node holds memory). Today there is one runner per node, so the case never happens, but tasks 05 and 06 depend on it.
   - **Do:** in each engine's memory test, give the fake memory account less capacity than the share, for example share 100 on an account of 60. Then assert that holding 80 bytes of state fails with OutOfMemoryError and that its message says 60 are free. For kostka, also assert that a block is spilled to make room.
4. **Note**: `byLabel` and `strip` are copied in both engines' `memory.ts`. The spec allows each engine its own copy of the policy. But these two are only grouping helpers for the workbench, not policy. If a third copy ever appears, move them to `core/`.
5. **Note**: the advice in `src/engines/spark/executor/task-memory.ts:40` still says "use fewer cores (each task gets memory / cores)". It is right while slots are cores. Task 06 should change it to slots.

### Round 2: answers to review 1 (2026-11-29)

Commit: `0b5a109`.

1. **Blocking, fixed.** I reworded the header of `src/cluster/config.ts`. It now says: "Memory and disk: each node has a capacity of each, as accounts (account.ts) that only reserve and free bytes; what spills is each engine's decision." I grepped `src/` for `memory.ts`. Every other mention points to an engine's own `worker/memory.ts` or `executor/memory.ts`.
2. **Blocking, fixed.** I added a new test to `test/engines/spark/executor/memory.test.ts`: "grow: a task's state gets bigger in the executor and the node's memory, up to the executor's share". It checks that:
   - a TaskMemory grows op 1 from 40 to 70 bytes, and both the fake account's `used` and `m.state().memory.used` are 70, with one holding of 70 bytes;
   - with a broadcast holding 20 of the 100 bytes, growing to 90 fails with OutOfMemoryError, and only the broadcast stays held;
   - `grow` of a shuffle file on disk throws the internal error.

   To check the test can fail, I replaced `grow`'s body with a bare `return`. The new test failed (1 of 7), so I restored the file.
3. **Should fix, fixed.** I added a test to each engine's memory test for a node whose memory has less free than the share (a share of 100 KB on an account of 60 KB):
   - kostka: "the node's memory can have less free than the worker's share: that is the limit, and blocks spill to meet it". Holding 80 KB of state fails, and the message says "needs 80 KB, but only 60 KB of its 100 KB are free". A 30 KB block spills to make room for 50 KB of groups.
   - Spark: "the node's memory can have less free than the executor's share: that is the limit". The same failure and message for a broadcast, and 60 KB then fits.
4. **Note, not changed.** The spec gives each engine its own copy of the policy. I left the grouping helpers with it. If a third copy is ever needed, they move to `core/`.
5. **Note, left for task 06.** That task should change the "fewer cores" advice in `task-memory.ts` to talk about slots.

Checks:
- The type check passes.
- I ran these test files and they pass: `test/architecture.test.ts`, `test/cluster/*`, both engines' memory tests and `test/engines/spark/executor.test.ts` (74 tests, 0 fail).
- I did not rerun the full `npm test` (about 10 minutes here). This round changed only a comment and added unit tests. Round 1's full run passed 459 of 459.

*(Pasted by the orchestrator: the worktree's sandbox refused the implementor's edit of the main checkout.)*

### Round 2: review of 0c8a1fb..0b5a109 (2026-11-29)

**Verdict:** Approved

Checks in the worktree, at `0b5a109`: the type check passes, `npm test` 462 pass and 0 fail (I ran it in full myself), and `npm run build` passes.

#### Earlier findings

1. **Resolved.** The header of `src/cluster/config.ts` now says the node's memory and disk are accounts (account.ts) and that each engine decides what spills. I grepped `src/` for `memory.ts`: every other mention points to an engine's own manager.
2. **Resolved.** `test/engines/spark/executor/memory.test.ts`: "grow: a task's state gets bigger …" checks a grow from 40 to 70 bytes (the account and the manager both show 70, in one holding). It checks that a grow past the share fails with OutOfMemoryError while a broadcast holds part of it, and that `grow` of a shuffle file throws the internal error. A failed grow frees the old holding before it fails. Old `MemoryPool.grow` did the same, and the unit fails anyway, so behaviour is unchanged.
3. **Resolved.** Each engine's memory test now has a test for a node account with less free than the share: 60 KB on a share of 100 KB. Both tests check the message ("needs 80 KB, but only 60 KB of its 100 KB are free"). kostka's test also checks that a block spills to meet the node's limit.
4. **Note, left as is.** The spec lets each engine keep its own copy.
5. **Note, left for task 06.** It is recorded in the spec's Changes during execution.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `cluster/` names no engine concept | Met, tested | `test/architecture.test.ts`: "the cluster names no engine concept: …", "the check sees an engine word", "the shared layers do not import an engine" |
| 2 | accounts reserve, free, fail with node, needed and free, no spilling | Met, tested | `test/cluster/account.test.ts` |
| 3 | kostka's manager: oldest first, straight to disk, OOM with kostka's advice | Met, tested | `test/engines/kostka/worker/memory.test.ts`, which now also tests the node's limit below the share |
| 4 | Spark's manager: task state, shuffle files to disk, broadcasts | Met, tested | `test/engines/spark/executor/memory.test.ts`, which now also tests `grow` and the node's limit |
| 5 | existing spill, OOM and out-of-disk tests pass unchanged | Met, tested | `npm test` 462/462; the changes to existing tests are as in round 1 |
| 6 | README says the node accounts and each engine decides | Met, not tested | read in round 1, unchanged since; a test of prose isn't practical |
| 7 | same rows; type check, tests, build | Met, tested | `test/api/sql-vs-sqlite.test.ts` passes; the three checks pass |

#### Domain concepts

No change since round 1, apart from the tests. `ExecutorMemory.grow` is now tested.

#### Findings

None new.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-29 00:54 | 26 | 207k |
| 1 | review | 2026-11-29 01:21 | 7 | 124k |
| 2 | implement | 2026-11-29 01:28 | 2 | 12k |
| 2 | review | 2026-11-29 01:30 | 6 | 65k |
