---
id: 02-transfers-book-both-ends
status: approved
depends_on: [01-node-resources-and-threads]
origin: planned
---

# 02: A transfer between two nodes books both ends

## Goal

When a unit on node A reads a block held by node B, the transfer books A's network
in and B's network out over the same interval: it starts at the earliest time, from
the unit's cursor on, when both are free for as long as it takes. A node serving its
blocks to many readers makes them take turns on its network out. Serves **G3**.

## Context

- Spec: **Design → The cluster and its nodes**, the paragraphs "A transfer between
  two nodes books both ends" (with its sequence diagram) and "Forgetting old
  bookings".
- Today (after task 01) a block read from another node books only the reader's
  network in. The blocks are read through `DataPlane` (`src/cluster/blocks.ts`);
  kostka reads pieces in `src/engines/kostka/unit-context.ts`, Spark reads shuffle
  files through `readBlock` in `src/engines/spark/sim.ts`. The unit needs to know
  which node holds the block, which the data plane already does.
- Bookings that end before a floor are forgotten. The floor becomes the event loop's
  current time, the same for every node (`src/cluster/loop.ts`), not the node's own
  earliest clock: a reader on A may book B's network out before B's clocks.
- Messages to the scheduler (coordinator, driver) and table reads book only the
  node's end: they are not machines (spec, Non-goals).
- The sender counts the bytes in its `network_out`.

## Acceptance criteria

1. A read of a block on node B from a unit on node A books A's network in and B's
   network out over the same interval: two units on different nodes that read from B
   at the same time take turns (the second has a `wait:network` segment), while B's
   own network reads at that time don't wait. Checked by: a unit test in
   `test/cluster/`, with no engine.
2. A booking on B made from A at a time before every one of B's thread clocks never
   overlaps an earlier booking of B's network out. Checked by: a unit test in
   `test/cluster/` that books B's out from B, advances B's clocks past it, then books
   from A at an earlier time.
3. After a query on 2 nodes with a shuffle (each engine), the sum of all nodes'
   `network_out` bytes equals the sum of the bytes they read from each other.
   Checked by: a test in `test/execution/` for each engine.
4. Stopping a node while another node is reading from it still recovers: the
   existing recovery tests of both engines pass unchanged. Checked by: `npm test`.
5. `README.md`'s cluster section says a transfer books both ends. Checked by: reading
   it.
6. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

### Round 1: implementation (2026-11-28)

Commit: `b838237` on `worktree-agent-af09e5cf9950f749f`. It finishes an interrupted
implementor's partial changes. I kept its design: `Resource.earliest`,
`DataPlane.holder` and `Unit.transfer`. I fixed a bug in it: the loop that finds the
start of a transfer stopped with a stale start whenever the reader's network in was
busy, and then threw "found both ends free ... but could not book them there". I
also wired Spark to it, which it had not done yet.

Assumptions checked:
- Task 01 already made the loop's current time the floor for forgetting bookings
  (`src/cluster/loop.ts` `advance()`: `node.forget(a.at)` for every node). Only the
  comments needed to change.
- kostka has one worker per node (`src/engines/kostka/sim.ts`: `threads = nodes.map(n
  => n.thread())`), so `ref.worker` is also the number of the node that holds the
  piece.

Design:
- `Unit.transfer(from: Node, bytes)` (`src/cluster/thread.ts`) books this node's
  network in and `from`'s network out over the same interval. It asks each end in
  turn with `Resource.earliest` until both say the same start, then books both. The
  receiver counts the bytes in `network_in` and the sender in `network_out`.
  `Unit.network` is now only for traffic to and from the scheduler.
- `DataPlane<N>.holder(node)` returns the node that holds a block.
  - kostka: `RunContext` calls `unit.transfer(plane.holder(ref.worker), …)` for a
    piece on another worker.
  - Spark: the domain port `TaskClock` gets `fetch(node, bytes)`, and
    `shuffleRead` uses it for a shuffle file on another node. `SimTaskClock`
    implements it with the plane.
- `UnitTiming.peers` lists the nodes a unit read from, and `Thread.last` keeps the
  last timing. Each sim adds those nodes to the step's touched set, because their
  frames (network_out) changed. `Thread.ended` now takes the timing.

Criteria:
1. `test/cluster/node.test.ts`, "a transfer between two nodes": "books the reader's
   network in and the holder's network out over the same interval…". A and C read
   from B at the same time, so C gets `wait:network`. B's own network-in read does
   not wait. Both ends are booked, and the bytes are counted. Also there: "waits
   until both ends are free at once", "when only the reader's network in is busy…"
   (the regression for the fixed bug) and "its rules…".
2. Same suite: "a booking on the holder made from another node, before every one of
   the holder's clocks, doesn't overlap its earlier booking". B books its out at
   10 ms and its clock moves to 100 ms. A transfer from A at 0 ms then starts when
   B's booking ends.
3. `test/execution/transfers.test.ts`, run for kostka and for Spark: on 2 nodes, a
   group-by with a shuffle, an empty result and no join. The test asserts that the
   sum of `network_out` equals the sum of (`network_in` − `storage_read`), and that
   it is > 0. With an empty result nothing goes to the scheduler, and with no join
   nothing is broadcast, so the only bytes in besides table reads are from the other
   node. `rowsBytes` samples rows and does not add up across calls, so the result's
   bytes could not be subtracted instead.
4. `npm test` passes. The kostka and Spark recovery tests are unchanged.
5. `README.md` cluster section: a paragraph "A transfer between two nodes books both
   ends", the network-out row, the loop's floor, and the data plane.
6. Type check, `npm test` (433 pass) and `npm run build` pass. The sql-vs-sqlite
   tests pass unchanged.

Departures:
- I re-recorded `test/fixtures/golden-kostka.json` and updated its header comment
  in `test/api/golden.test.ts`. 24 digests changed. I checked against the base
  commit by dumping every case's steps (without times) and rows from both trees:
  - step counts: none changed;
  - step texts: 36 runs differ, only in the order of events (for example
    "2 splits of P1 not done yet") and a cached hash table's size, both because
    the timing changed;
  - rows: 4 unsorted queries return them in a different order, the same as sets.
  The 1-core and 2-core runs still give the same digest.
- No workbench code changed, so I did not check it in a browser. Peers' network out
  now shows real bytes in the node cards.

Gotchas:
- `npm`/`node` are not on PATH in this environment: use
  `export PATH=$HOME/.local/node/bin:$PATH`.
- The golden fixture digests the simulated ms of every step, so any timing change
  breaks it (48 failures in `test/api/golden.test.ts`) even though rows are right.
  It is re-recorded by running `goldenOf` over `GOLDEN_CASES`. There is no script
  for that; the fixture uses `JSON.stringify(…, null, 1)` plus a trailing newline.
- `rowsBytes` is a sampled estimate, not additive, so byte totals can't be
  reconstructed from result rows.

### Round 2: review of b838237..b838237 (2026-11-28)

**Verdict:** Changes needed (1 blocking)

Checks run in the worktree: the type check passes, `npm test` passes (433 tests),
`npm run build` passes.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | A's network in and B's network out over one interval; readers of B take turns; B's own reads don't wait | Met, tested | `test/cluster/node.test.ts`: "a transfer between two nodes" / "books the reader's network in and the holder's network out over the same interval…", plus "waits until both ends are free at once…" and "when only the reader's network in is busy…" |
| 2 | A booking on B from A, before B's clocks, never overlaps B's earlier booking | Met, tested | `test/cluster/node.test.ts`: "a booking on the holder made from another node, before every one of the holder's clocks, doesn't overlap its earlier booking" |
| 3 | After a 2-node shuffle query, the sum of `network_out` equals the bytes read from each other (each engine) | Met, tested, for the final state only | `test/execution/transfers.test.ts`, one test per engine in the registry. But see finding 1: the frames of the steps before the end are not checked, and they are wrong without the peers' touch. |
| 4 | Stopping a node mid-read still recovers; recovery tests unchanged | Met, tested | `npm test` passes; no recovery test was changed (`git diff main...HEAD -- test/engines` touches only the executor's fake ports) |
| 5 | README says a transfer books both ends | Met, not tested | read `README.md`, cluster section: the paragraph "A transfer between two nodes books both ends", the network-out row, the loop's floor and the data plane. A doc is checked by reading. |
| 6 | Same rows; type check, tests, build pass | Met, tested | `test/api/sql-vs-sqlite.test.ts` passes unchanged; the golden fixture was re-recorded with the reason in its header and in the Log (times changed, step counts did not) |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Unit.transfer(from, bytes)` (`src/cluster/thread.ts`) | added | ✓ | ✓ (both ends, same interval; fails on a transfer to itself; floor) | ✓ |
| `Resource.earliest` (`src/cluster/resource.ts`) | added | ✓ | ✓ | ✓ (`test/cluster/resource.test.ts`) |
| `UnitTiming.peers`, `Thread.last` (`src/cluster/thread.ts`) | added | ✓ | ✓ | `peers` ✓; `Thread.last` only through the sims, and their use of it is untested: finding 1 |
| `DataPlane<N>.holder` (`src/cluster/blocks.ts`) | added | ✓ | ✓ | ✓ (`test/cluster/blocks.test.ts`) |
| `TaskClock.fetch(node, bytes)` (`src/engines/spark/executor/ports.ts`) | added | ✓ | ✓ | the executor's use of it is not told apart from `network` in the fake: finding 2 |

#### Findings

1. **Blocking** (test): `src/engines/kostka/sim.ts:254` and `src/engines/spark/sim.ts:293-295`
   - **What:** each sim adds the nodes a unit read from (`peers`) to the step's touched set, so
     that the holder's frame shows its new `network_out` at that step. No test checks this. I
     replaced both sets with `new Set([w.id])` / `new Set([e.id])`: every test still passes
     (`test/execution/transfers.test.ts` too, because a later step touches the holder before the
     end). Yet the history is then wrong: on the query of `transfers.test.ts`, 8 of kostka's 24
     steps and 8 of Spark's 41 steps show a sum of `network_out` that differs from the sum of
     `network_in − storage_read`.
   - **Why:** AGENTS.md and review-task §6: every new behaviour is tested. The workbench shows
     these per-step frames, so a stale holder frame is what a learner would see.
   - **Do:** in `test/execution/transfers.test.ts`, for each engine, check the equality at every
     step, not only at the end: `for (let i = 0; i < e.events.length; i++)` compare the two sums
     over `e.state(i).nodes`. Make sure it fails with the touched sets cut back to the unit's own
     node.
2. **Should fix** (test): `test/engines/spark/executor.test.ts:23`
   - **What:** the fake `fetch` pushes into the same `network` array as `network`, and drops the
     node. So no executor test can tell whether a shuffle read from another node calls
     `fetch(m.node, bytes)` or `network(bytes, "in")`, or which node it names. Only the
     integration test catches it.
   - **Why:** the executor is domain code; its use of the new port should be checked by its own
     unit test, with no simulation (AGENTS.md: domain objects are unit-testable).
   - **Do:** record fetches apart (for example `fetches: [node, bytes][]`), and in the test that
     reads a shuffle file held by another executor, assert that `fetch` was called with that
     executor's node and the file's bytes, and that `network` was not.
3. **Note**: `src/cluster/thread.ts:64` (`Thread.last`). The sims read the peers back from the
   thread after the unit ended. Returning them with the unit's timing to the sim (which already
   gets it from `end()`) would avoid this extra state on the thread. Optional.

### Round 3: answers to review 2 (2026-11-28)

Commit: `28d4676`. Type check, `npm test` (434 pass) and `npm run build` pass.

1. **Fixed.** `test/execution/transfers.test.ts` now checks every step of the
   history for each engine: over `e.state(i).nodes`, the sum of `network_out` must
   equal the sum of `network_in − storage_read`. To show that it catches the bug, I
   cut each sim's touched set back to the unit's own node. Kostka then fails, and
   Spark fails at "step 18: the bytes sent are the bytes read from each other". I
   restored both sims afterwards.
2. **Fixed.** In `test/engines/spark/executor.test.ts`, the fake ports now record
   `fetch` calls apart from `network`, as `fetches: [node, bytes][]`.
   - New test: "a reduce task reads a shuffle file another node holds by fetching
     it from that node". Executor 1 reads the file that executor 0 wrote. The test
     asserts that `fetch` was called with node 0 and the bytes of each non-empty
     partition. It also asserts that `network` was called only for the two result
     sends.
   - The existing local-read test now asserts that there were no fetches.
   - When I swapped `fetch` for `network(bytes, "in")` in the executor, the new test
     failed.
3. **Not changed (note).** Kostka's unit timing comes back to the worker's domain
   (`RunContext.end` → `WorkerNode.run`), not to the sim. Returning the peers
   through it would add a field that the domain protocol has to carry for the sake
   of the infrastructure's history. `Thread.last` keeps that inside `cluster/`.

### Round 4: review of b838237..28d4676 (2026-11-28)

**Verdict:** Approved

Checks run in the worktree: the type check passes, `npm test` passes (434 tests),
`npm run build` passes.

#### Earlier findings

1. **Resolved.** `test/execution/transfers.test.ts` now checks the equality at every
   step. I cut both sims' touched sets back to the unit's own node
   (`src/engines/kostka/sim.ts:254`, `src/engines/spark/sim.ts:295`): kostka fails at
   step 14 and Spark at step 18. Restored.
2. **Resolved.** The fake ports record `fetches` apart. The new test "a reduce task
   reads a shuffle file another node holds by fetching it from that node" asserts the
   node and bytes of each fetch, and that `network` is used only for the result sends.
   I made the executor fetch from a wrong node (`src/engines/spark/executor/executor.ts:228`):
   the test fails. Restored.
3. **Note, kept as is.** The answer holds: returning the peers through the worker's
   domain protocol would make the domain carry data only the history needs.
   `Thread.last` keeps it inside `cluster/`.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | A's network in and B's network out over one interval; readers of B take turns; B's own reads don't wait | Met, tested | `test/cluster/node.test.ts`: "a transfer between two nodes" suite |
| 2 | A booking on B from A, before B's clocks, never overlaps B's earlier booking | Met, tested | `test/cluster/node.test.ts`: "a booking on the holder made from another node, before every one of the holder's clocks, doesn't overlap its earlier booking" |
| 3 | After a 2-node shuffle query, the sum of `network_out` equals the bytes read from each other (each engine) | Met, tested | `test/execution/transfers.test.ts`, per engine, at every step |
| 4 | Stopping a node mid-read still recovers; recovery tests unchanged | Met, tested | `npm test`; recovery tests unchanged |
| 5 | README says a transfer books both ends | Met, not tested | read `README.md`, cluster section; a doc is checked by reading |
| 6 | Same rows; type check, tests, build pass | Met, tested | `test/api/sql-vs-sqlite.test.ts` unchanged and passing; golden fixture re-recorded with its reason |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Unit.transfer(from, bytes)` | added | ✓ | ✓ | ✓ |
| `Resource.earliest` | added | ✓ | ✓ | ✓ |
| `UnitTiming.peers`, `Thread.last` | added | ✓ | ✓ | ✓ (now through `transfers.test.ts` at every step) |
| `DataPlane<N>.holder` | added | ✓ | ✓ | ✓ |
| `TaskClock.fetch(node, bytes)` | added | ✓ | ✓ | ✓ (`test/engines/spark/executor.test.ts`) |

#### Findings

None new.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement (interrupted, earlier session) | 2026-11-28 22:26 | ~6 | unknown |
| 1 | implement (resumed) | 2026-11-28 22:50 | 25 | 125k |
| 1 | review | 2026-11-28 23:14 | 8 | 82k |
| 2 | implement | 2026-11-28 23:22 | 7 | 14k |
| 2 | review | 2026-11-28 23:29 | 7 | 64k |
