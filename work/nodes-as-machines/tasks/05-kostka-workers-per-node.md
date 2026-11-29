---
id: 05-kostka-workers-per-node
status: approved
depends_on: [04-engine-memory-managers]
origin: planned
---

# 05: kostka places several workers on a node

## Goal

kostka's setting `workersPerNode` (1 to 8, default 1) places workers `W0`, `W1`, …
in turn on the nodes (worker *w* on node `w % nodes`), each with its own thread and a
memory share of `node memory / workers on the node`. The planner plans for every
worker ("auto" makes 2 shuffle partitions per worker). Stopping a node takes every
worker on it. Serves **G2** (and the kostka part of **G4**).

## Context

- Spec: **Design → Placement and memory, in each engine** (the kostka bullet and
  "Memory managers"), **Design → Reads** (a block on the same node is a local read),
  **Failures and limits**, **Workbench and docs** (Options).
- Today `src/engines/kostka/sim.ts` makes one `WorkerNode` per node with the node's
  id, and `split()` maps a step's worker to its node one to one. The planner gets
  `workers: q.cluster.nodes` (`src/engines/kostka/engine.ts`); the coordinator gets
  `workers: cluster.nodes`. Settings are checked in `kostkaSettings`.
- Worker ids and node ids differ from now on: the step's `node` is the worker's node,
  messages name the worker.
- A worker reading a piece another worker on the same node holds reads it locally:
  no network bytes.
- The workbench's Options get "Workers per node" for kostka (`src/ui/app/`, where
  the engine's settings are shown).

## Acceptance criteria

1. kostka with `workersPerNode: 3` on 2 nodes has 6 workers, on nodes 0, 1, 0, 1, 0,
   1, and plans for 6 workers (the planner's `workers` is 6, so "auto" shuffle
   partitions are 12, 2 per worker); its result equals SQLite's. Checked by: a test in
   `test/engines/kostka/`, and the configuration added to
   `test/api/sql-vs-sqlite.test.ts`.
2. Stopping a node with 2 kostka workers on it gives the coordinator a `WorkerGone`
   for each, and the query returns the same rows as without the failure, when the
   node is stopped at any of many steps. Checked by: a recovery test in
   `test/engines/kostka/`.
3. 2 kostka workers on a node of 4 MB may hold at most 2 MB each: state of 3 MB on
   one fails with `OutOfMemoryError` naming the share. Checked by: a test in
   `test/engines/kostka/`.
4. With `workersPerNode: 2` on 1 node, pieces read between the two workers move no
   network bytes. Checked by: a test in `test/engines/kostka/`.
5. `workersPerNode` outside 1 to 8, or not an integer, fails with an error that says
   the range. Checked by: a test in `test/engines/kostka/`.
6. The Options show Workers per node for kostka, and a query run with 2 on 2 nodes
   shows 4 workers in the Workers tab and 2 lanes per node on the timeline. Checked
   by: a run in the browser.
7. `README.md`'s kostka section describes `workersPerNode` and the memory share.
   Checked by: reading it.
8. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

### Round 1: implementation (2026-11-29)

Commits: `74f6a8e` (rebased on `9408f4e` first).

**Assumptions checked.** Most of the placement was already in `sim.ts` after 03/04
(`placement`, `workersOn`, a thread per worker, `WorkerGone` for each worker on a
stopped node). Two places still took a worker id for a node id, which only showed
once workers and nodes differ:

- `unit-context.ts` `fetch()` read the piece from node `ref.worker` and called it
  local only if `ref.worker === this.worker`. Now `RunContext` gets `nodeOf` and
  reads from the writer's node; a piece written by any worker on the same node is a
  local read.
- `sim.ts` `drain()` queued a worker's events as sent from node `w.id`
  (`loop.send(at, w.id, …)`), so `stopNode(n)` would have lost the wrong worker's
  undelivered events. Now it is sent from `nodeOf(w.id)`.

**Design.**
- `workersPerNode` is a kostka setting (`kostkaSettings`, `KostkaError`
  "workersPerNode must be a whole number from 1 to 8, got …"), split off before the
  planner: the planner gets `workers: nodes × workersPerNode`;
  `SimExecution(plan, cluster, planIds, workersPerNode)`.
- Worker *w* is on node `w % nodes`; its share is `floor(node memory /
  workersPerNode)`. `WorkerFrame` gains `thread` (its lane on the node); the state's
  `settings` include `workersPerNode`.
- Workbench: Options get "workers per node" in kostka's planner group (1, 2, 3, 4,
  6, 8); the cluster's selects say "Nodes", "Memory per node", "Disk per node" for
  both engines; the summary says how many workers; auto partitions use workers.
  `EngineViews.threadName` takes the state (`threadName(state, node, thread)`) so
  kostka names a lane by the worker on that thread; kostka's `nodeName` is now
  `node N` (steps' tags, the trace's "on node N", the Stop button's title).
- The 03 note on `QueryOptions.cluster.workers?: unknown`: kept as it is. The
  refusal's message already points to `workersPerNode`, which now exists, and the
  type is still needed to refuse `workers` with that message.

**Criteria.**
1. `execution: several workers per node` › "workersPerNode 3 on 2 nodes: 6 workers,
   on nodes 0, 1, 0, 1, 0, 1, and a plan for 6" (`test/engines/kostka/execution.test.ts`),
   and `{ cluster: { nodes: 2, batchRows: 16, splitRows: 20 }, settings: { workersPerNode: 3 } }`
   added to `CONFIGS` (`test/helpers/sql-cases.ts`), which `test/api/sql-vs-sqlite.test.ts` runs.
   **Changed wording:** was "and plans 6 partitions"; now "plans for 6 workers (the
   planner's `workers` is 6, so "auto" shuffle partitions are 12, 2 per worker)".
   The planner never made "6 partitions" from 6 workers: "auto" is 2 per worker, as
   it was 2 per node before. The spec's own words are "the planner's partition count
   is the number of workers … as it is the number of nodes today", which is what the
   new wording checks.
2. "a node stopped at any step takes both its workers: a WorkerGone for each, and
   the same result": 2 nodes × 2 workers, stopped every 4 steps (at least 10 stops),
   exactly `WorkerGone: W{n}` and `WorkerGone: W{n+2}`, same rows, nothing ran on the
   node afterwards, some split ran again.
3. "2 workers on a node of 4 MB may hold 2 MB each: 3 MB of state on one is out of
   memory": shares are 2 MB; a 3 MB hold on W0 throws `OutOfMemoryError` "W0 (on node
   0) ran out of memory: a hash table needs 3.0 MB, but only 2.0 MB of its 2.0 MB are
   free…", while the node still has 4 MB free; W1 can hold 2 MB.
4. "workersPerNode 2 on 1 node: pieces read between the two workers move no network
   bytes": both workers write and read pieces; the node's `network_in` equals its
   `storage_read` (only table reads). With 2 nodes the same query has `network_in >
   storage_read`. (Before the `fetch()` fix this query failed: it read node 1.)
5. `test/engines/kostka/engine.test.ts` › "workersPerNode outside 1 to 8, or not a
   whole number, fails with the range" (0, 9, -1, 2.5, "2", null).
6. Browser (headless Chromium driven over CDP, `npm run dev`): loaded the
   users/orders sample on Tables, opened "Sample · revenue per city", set workers
   per node 2 and nodes 2: the summary read "kostka · 4 workers, auto joins, 8
   partitions"; ran to the end: the Workers tab showed cards W0 (node 0), W1 (node 1),
   W2 (node 0), W3 (node 1), each "memory … of 1.0 MB" (2 MB / 2), and the timeline
   lanes W0, W2 in node 0's row and W1, W3 in node 1's.
7. README: kostka's settings paragraph (`workersPerNode`, workers = nodes ×
   workersPerNode), Workers bullet (placement `w % nodes`, shared block store, local
   reads), memory manager bullet (the memory share, the error naming it), the
   cluster section and the workbench description.
8. `npx tsc --noEmit -p . --noUnusedLocals --noUnusedParameters` passes; `npm test`
   467 pass, 0 fail; `npm run build` passes.

**Gotchas.**
- Two worker-id-as-node-id bugs (`fetch()` in `unit-context.ts`, `loop.send` in
  `sim.ts` `drain()`) were invisible while worker w was node w; tests with one worker
  per node can't catch them.
- `node`/`npx` are not on PATH in a non-login shell here: use
  `$HOME/.local/node/bin`.
- The Workers tab's cards still show node numbers (splits, busy, storage and network
  bytes) under each worker, so two workers on a node show the same figures. Task 08
  moves machine numbers to the Nodes tab.
- Headless Chromium over CDP from Node's `WebSocket` needs
  `--remote-allow-origins=*`, else the socket never opens and nothing happens.

### Round 1: review of 74f6a8e..74f6a8e (2026-11-29)

**Verdict:** Changes needed (2 blocking)

Checks in the worktree: the type check passes; `npm test` 467 pass, 0 fail;
`npm run build` passes.

**Changed criterion 1.** The reason holds: "auto" shuffle partitions are 2 per worker
(`src/engines/kostka/physical/planner.ts:43-45`), so 6 workers never gave 6
partitions. The new wording checks what the spec's design says (the planner's
`workers` is nodes × workersPerNode, as it was nodes before), so it still shows the
goal. Two places still carry the old words: see finding 4.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | 3 per node on 2 nodes: 6 workers on 0,1,0,1,0,1, planner's `workers` 6, 12 auto partitions, = SQLite | Met, tested | `test/engines/kostka/execution.test.ts`: "workersPerNode 3 on 2 nodes: 6 workers, …"; the config in `test/helpers/sql-cases.ts` `CONFIGS`, run by `test/api/sql-vs-sqlite.test.ts` |
| 2 | stopping a node with 2 workers: a `WorkerGone` for each, same rows, at many steps | Not met (evidence too weak) | "a node stopped at any step takes both its workers …" only ever stops node 0, and does not cover the `drain()` fix: findings 1 and 2 |
| 3 | 2 workers on 4 MB: 2 MB each, 3 MB of state fails naming the share | Met, tested | "2 workers on a node of 4 MB may hold 2 MB each: …" (message "of its 2.0 MB"; the node still has 4 MB free) |
| 4 | 2 per node on 1 node: pieces read between workers move no network bytes | Met, tested | "workersPerNode 2 on 1 node: pieces read …". I put back the old local check (`ref.worker !== this.worker`) in `unit-context.ts`: this test and two others fail. |
| 5 | `workersPerNode` outside 1 to 8 or not whole fails with the range | Met, tested | `test/engines/kostka/engine.test.ts`: "workersPerNode outside 1 to 8, or not a whole number, fails with the range" |
| 6 | Options show it; 2 on 2 nodes: 4 workers in the Workers tab, 2 lanes per node | Met, not tested | I did not run it in a browser myself; I read the code. `query.tsx` adds the select and sends `workersPerNode`; `timeline.tsx` makes a lane per thread of each node, named by `KOSTKA_VIEWS.threadName` from the worker on that thread; the state's `thread` field and 2 threads per node are tested (criterion 1's test asserts `[3, 3]` threads). The implementor's browser run describes the expected view. A test of the view isn't practical: there is no UI test harness. |
| 7 | README describes `workersPerNode` and the memory share | Met | read: settings paragraph, Workers bullet, memory manager bullet, cluster section, workbench |
| 8 | same rows as before; checks pass | Met, tested | the whole suite and `sql-vs-sqlite` pass; type check and build pass |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `KostkaSettings` / `kostkaSettings` (`engines/kostka/engine.ts`) | changed: `workersPerNode` | ✓ header updated | ✓ range; `KostkaError` names the range | ✓ `engine.test.ts` |
| `WorkerFrame.thread` (`sim.ts`) | added | ✓ | ✓ | ✓ (criterion 1's test) |
| `RunContext` (`unit-context.ts`, infrastructure) | changed: `nodeOf`, local read by node | ✓ | ✓ | ✓ via criterion 4 |
| `SimExecution` placement and `drain()` (infrastructure) | changed | ✓ header updated | ✓ | `drain()` change untested: finding 1 |
| `PieceRef.id` | comment changed: unique on the node | ✓ true (ids come from the node's `BlockStore.put`) | ✓ | n/a |
| `EngineViews.threadName(state, node, thread)` (UI) | changed | ✓ | ✓ | view, checked by reading |

#### Findings

1. **Blocking**: `src/engines/kostka/sim.ts:217` (`drain()`), no test
   - **What:** the fix that sends a worker's events from its node
     (`this.loop.send(at, this.nodeOf(w.id), event)`) is not tested. I put back the
     old line (`this.loop.send(at, w.id, event)`) and every test still passes, also
     with the recovery test changed to stop node 0 and node 1 in turn.
   - **Why:** new behaviour must be tested. With the old line, the undelivered events
     of W2 and W3 (2 nodes × 2 workers) are sent "from" nodes 2 and 3, so stopping
     their real node does not lose them.
   - **Do:** add a test in `test/engines/kostka/execution.test.ts` with 2 nodes × 2
     workers that steps until W2 (or W3) has an event queued and not yet delivered,
     stops its node (node `w % 2`), and asserts that this event is never delivered to
     the coordinator (no event from that worker in the steps after its
     `WorkerGone`). Check that it fails with the old line.
2. **Blocking**: `test/engines/kostka/execution.test.ts:440`
   - **What:** `const n = at % 2` with `at += 4` is always 0, so the recovery test
     only ever stops node 0. Node 1's workers (W1, W3) are never stopped, and the
     second node is where a mix-up of worker ids and node ids would show.
   - **Why:** the evidence for criterion 2 must cover the stated conditions and fail
     if the behaviour broke.
   - **Do:** pick the node from the stop's index, for example
     `const n = (at / 4) % 2`, so the stops alternate between node 0 and node 1, and
     keep the assertions (`WorkerGone: W${n}`, `WorkerGone: W${n + 2}`). I checked:
     the test passes that way.
3. **Should fix**: `test/api/sql-vs-sqlite.test.ts:3`
   - **What:** the header's second line is now much longer than the others.
   - **Do:** rewrap the header comment to the file's width.
4. **Should fix** (docs): the task's Goal (line 14, "The planner plans one partition
   per worker") and the spec's exit criterion 4 (`work/nodes-as-machines/spec.md`,
   "plans 6 partitions") still say the old thing.
   - **Do:** in the Goal, say "The planner plans for all the workers (its `workers`
     is nodes × workersPerNode)". The orchestrator should fix the spec's exit
     criterion 4 the same way.
5. **Note**: the Workers tab's cards show node figures under each worker, so two
   workers on a node show the same numbers. The implementor noted it, and task 08
   moves them to the Nodes tab; nothing to do here.

### Round 2: answers to review 1 (2026-11-29)

Commit: `2c96525`. Type check passes; `npm test` 468 pass, 0 fail.

1. **Done.** New test "what W2 sent and was not delivered is lost with its node,
   node 0" (`test/engines/kostka/execution.test.ts`). It uses 2 nodes × 2 workers and
   steps until the last step is W2's split, whose SplitDone is still queued. Then it
   stops node 0 and checks two things: W2's SplitDone is logged as `lost`, and no
   `split_done` step after the stop handles an event from W2. With the old line
   (`this.loop.send(at, w.id, event)`), the test fails. I checked this, then put the
   fix back.
2. **Done.** The recovery test now picks `const n = (at / 4) % 2`, so the stops take
   node 0 and node 1 in turn. The `WorkerGone: W${n}` / `W${n + 2}` assertions stay.
3. **Done.** Rewrapped the header of `test/api/sql-vs-sqlite.test.ts`.
4. Left to the orchestrator, as it asked (the Goal and the spec's exit criterion 4
   are already reworded).
5. Note. Nothing to do here: task 08 moves those numbers.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-29 01:36 | 37 | 163k |
| 1 | review | 2026-11-29 02:14 | 15 | 87k |
| 2 | implement | 2026-11-29 02:29 | 8 | 12k |
| 2 | review | 2026-11-29 09:21 | 11 | 56k |

### Round 2: review of 74f6a8e..2c96525 (2026-11-29)

**Verdict:** Approved

Checks in the worktree: the type check passes; `npm test` 468 pass, 0 fail;
`npm run build` passes.

**Earlier findings.**
1. Resolved. "what W2 sent and was not delivered is lost with its node, node 0"
   steps until W2's SplitDone is queued, stops node 0, and asserts it is logged as
   `lost` and never handled. I put back the old line in `sim.ts` `drain()`
   (`this.loop.send(at, w.id, event)`): this test fails, the others in the group
   pass. Then I restored the fix.
2. Resolved. `const n = (at / 4) % 2` makes the stops take node 0 and node 1 in
   turn, with `WorkerGone: W${n}` and `W${n + 2}` asserted at each.
3. Resolved. The header of `test/api/sql-vs-sqlite.test.ts` is rewrapped.
4. Resolved in the task file: the Goal now says "The planner plans for every
   worker". The spec's exit criterion is the orchestrator's to check.
5. Note, nothing to do.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | 3 per node on 2 nodes: 6 workers on 0,1,0,1,0,1, planner's `workers` 6, = SQLite | Met, tested | `test/engines/kostka/execution.test.ts`: "workersPerNode 3 on 2 nodes: …"; the config in `test/helpers/sql-cases.ts`, run by `test/api/sql-vs-sqlite.test.ts` |
| 2 | stopping a node with 2 workers: a `WorkerGone` for each, same rows, at many steps | Met, tested | "a node stopped at any step takes both its workers …" (both nodes now), and "what W2 sent and was not delivered is lost with its node, node 0" |
| 3 | 2 workers on 4 MB: 2 MB each, 3 MB fails naming the share | Met, tested | "2 workers on a node of 4 MB may hold 2 MB each: …" |
| 4 | 2 per node on 1 node: no network bytes between workers | Met, tested | "workersPerNode 2 on 1 node: pieces read …" (fails with the old local check, round 1) |
| 5 | out of 1 to 8 or not whole fails with the range | Met, tested | `test/engines/kostka/engine.test.ts`: "workersPerNode outside 1 to 8, …" |
| 6 | Options and 4 workers, 2 lanes per node | Met, not tested | as in round 1: the code read and the implementor's browser run; the data behind it (`thread`, threads per node) is tested. No UI test harness exists. |
| 7 | README describes it | Met | read in round 1; unchanged since |
| 8 | same rows; checks pass | Met, tested | full suite, type check, build |

#### Domain concepts

No change since round 1's table; the `drain()` change now has its test.

#### Findings

6. **Note**: `test/engines/kostka/execution.test.ts:460`: the `!` in `ranOnW2`
   has no comment. It holds today (the log is not empty when it is first called,
   or the test would throw), but a short comment, or `e.events.at(-1)` with a
   check, would follow the rule.
