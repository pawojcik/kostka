---
id: 01-node-resources-and-threads
status: approved
depends_on: []
origin: planned
---

# 01: A node's cores, network and disk as separate resources, used by threads

## Goal

A node has three kinds of resources that are booked separately: its cores (capacity
`cores`), its network in and network out (capacity 1 each), and its disk (capacity
1). Units of work run on **threads**, not on cores: a thread runs one unit at a time
on its own clock, and its unit waits for a core only for CPU work, for the network
only for network transfers, and for the disk only for disk IO. Table reads go over
the network. Serves **G3**.

Placement stays as it is today in this task: kostka starts one thread per worker
(one worker per node), Spark one thread per slot (as many slots as the node's
cores). Only the time model changes.

## Context

- Spec: **Design → The cluster and its nodes** (the resource table, the first
  sequence diagram, the paragraph on booking), **Failures and limits**,
  **Compatibility** (times change; what stays true), **Workbench and docs** (the
  timeline bullet).
- Leave transfers between nodes booking only the reader's network in for now: task
  02 books the sender's end. Leave memory and blocks as they are (task 04).
- Start from `src/cluster/node.ts` (`IoChannel`, `Node`, `Unit`), `src/cluster/loop.ts`
  (`Runnable` names a `node` and a `core`; `peek` reads the core's clock),
  `src/cluster/config.ts` (`ioCost`, `IO_PROFILES`), and the adapters that use them:
  `src/engines/kostka/unit-context.ts` (`RunContext`), `src/engines/kostka/sim.ts`
  (`begin(0, start)`), `src/engines/spark/sim.ts` (`SimTaskClock`, `n.begin(slot,
  start)`), `src/engines/spark/executor/ports.ts` (`TaskClock`), and
  `test/helpers/toy-engine.ts`.
- `UnitFrame` (`src/execution/engine.ts`) names a `core`; it names a `thread`
  instead: the engine's lane on its node. The timeline (`src/ui/app/timeline.tsx`)
  draws a lane per thread, named by the engine's views (`src/ui/app/engines/views.ts`
  gets a way to name a thread), and hatches waits by what they waited for.
- Generalize `IoChannel` into one booking structure with a capacity, rather than
  writing a second one for cores.

## Acceptance criteria

1. On a node with 2 cores and 6 threads, no more than 2 units do CPU work at any
   moment, and a unit that found both cores busy has a `wait:cpu` segment. Checked
   by: a unit test of `Node` and `Thread` in `test/cluster/`, with no engine.
2. On one node, a unit's network read and another unit's disk write at the same time
   don't wait for each other; two network reads at the same time do, the second with
   a `wait:network` segment. Checked by: a unit test in `test/cluster/`.
3. A unit holds no core while it waits for or does network or disk IO: on a node with
   1 core, one thread's CPU work runs during another thread's network read. Checked
   by: a unit test in `test/cluster/`.
4. A table read is counted in the node's `network_in` bytes, booked on its network
   in, and priced by the slower of the profile's storage and network bandwidth (and
   the storage latency). Checked by: a unit test in `test/cluster/`.
5. Every unit's segments are in order, don't overlap, end at the unit's end, and each
   wait segment names `cpu`, `network` or `disk`. Checked by: a test that runs a
   multi-stage query on 2 nodes of 2 cores with each engine and checks every
   `UnitFrame` (`test/execution/`).
6. Under `cpu: "model"` every run of a query takes the same simulated time, more
   nodes finish sooner, and an IO profile changes IO time only: the existing tests of
   these pass with no change to what they assert. Checked by: `npm test`.
7. The timeline shows a lane per thread, named by the engine (kostka "W0"; Spark
   "executor 0 · slot 1"), with waits hatched by kind and a legend. Checked by: a run
   in the browser for both engines on 2 nodes of 2 cores.
8. `README.md`'s cluster section describes threads and the three resources, and the
   Spark tutorial's "Side by side" step no longer says slots run on cores or share
   one IO channel. Checked by: reading them (the tutorial in the browser).
9. Every query returns the same rows as before (the SQLite comparison passes); the
   type check, `npm test` and `npm run build` pass.

## Log

### Round 1: implementation (2026-11-28)

(Written by the implementor; pasted by the orchestrator, because the worktree's sandbox refused the implementor's edit of this file in the main checkout.)

Commit: `7330a82` on branch `worktree-agent-a613d25e268c9570e`.

**Design.**
- `src/cluster/resource.ts` (new): `Resource`, the IO channel generalized. A capacity of k means k lanes, each a sorted list of bookings that never overlap. A piece goes to the lane where it can start earliest (the first lane on a tie). `forget(time)` drops bookings that ended by then; booking before that time fails with an internal error.
- `src/cluster/thread.ts` (new): `Thread` (its own clock, one unit at a time, `begin(start)`) and `Unit`, moved from node.ts. The unit's IO methods are now `readTable(bytes)` (books network in, counts `storage_read` and `network_in`, category `storage`), `network("in"|"out", bytes)` and `disk("write"|"read", bytes)`. They replace `io(kind, bytes, counter)`, because the resource now depends on the direction and not only on the category.
- `Node` has `cores`, `networkIn`, `networkOut` and `disk` resources, `thread()`, `threads` and `forget(time)`. `NodeFrame` gives `cores: number` and `threads: {clock_ms}[]` in place of `cores: {clock_ms}[]`.
- `SegmentKind` and `WaitFor` moved to `core/time.ts`, so the engines' protocols use them without importing `cluster/`.
- `config.ts`: `tableReadCost` = storage latency + bytes at the slower of storage MB/s and network MB/s (a bandwidth of 0 is free, so it is never the slower). `Device` is now only "disk" | "network". The IO profile labels say that storage comes over the network.
- `loop.ts`: `Runnable` is `{ thread, arrived }`. `advance()` calls `node.forget(a.at)` on every node before it acts. The spec puts this rule in task 02, but threads made the old floor (the earliest core clock) useless.
- Adapters: kostka's sim starts one thread per worker, Spark's one per slot. `wave()` in both keys on the thread. `UnitFrame.thread` replaces `core`.
- Workbench: `EngineViews.threadName(node, thread)` (kostka `W<n>`, Spark `executor <n> · slot <s>`). The timeline draws a lane per thread; the label column's width fits the longest name. Each kind of wait has its own hatching (cpu, network, disk), with a legend. The Executors card counts slots from `threads.length`.

**Departure from the spec:** `Node.thread()` takes no name: the views name the lanes. The spec's `Cluster.thread(node, name)` is task 03's.

**Acceptance criteria.**
1. `test/cluster/node.test.ts` › "2 cores, 6 threads: at most 2 units do CPU work at once; the others wait for a core": a sweep over the cpu segments finds at most 2 at once, and some unit has `wait:cpu`.
2. `node.test.ts` › "a network read and a disk write at once don't wait for each other; two network reads do": the second read starts with `wait:network`. Also tested: sending and receiving don't wait for each other, and two disk reads give `wait:disk`.
3. `node.test.ts` › "a unit holds no core while it does IO: on 1 core, one thread's CPU work runs during another's network read".
4. `node.test.ts` › "a table read is counted in network_in, booked on the network in, and priced by the slower of storage and network". Checked on the cloud profile, on a profile whose storage is slower, and on `none`.
5. `test/execution/units.test.ts`: query s1 on 2 nodes of 2 cores, with each engine in the registry. Every `UnitFrame`'s segments are in order, don't overlap, end at `end_ms`, and each wait names cpu, network or disk.
6. `npm test`: the existing tests of determinism, more nodes finishing sooner, and IO profiles changing IO time only pass with unchanged assertions. In the Spark tests the only changes are field renames (`u.core` → `u.thread`) and `"wait"` → `"wait:network"`.
7. Browser (headless Chromium over the DevTools protocol): loaded the sample on the Tables tab, then ran s1 on 2×2 with each engine. kostka's lanes are "W0" and "W1". Spark's are "executor 0 · slot 0" to "executor 1 · slot 1", with all three wait hatchings in the tasks and the legend under the timeline.
8. README: the cluster section (a resource table and a Threads bullet), the layout, ExecState, Spark's slots and time, and the workbench timeline. The Spark tutorial's "Two cores per node", "Side by side", "Run a wave" and its summary are rewritten. The tutorial text was checked in the built bundle only; I did not step through the whole tutorial in the browser.
9. The type check, `npm test` (422 pass, 0 fail) and `npm run build` pass, and the SQL-vs-SQLite comparisons pass.

**Golden fixture recorded again:** times change by design (spec, Compatibility), so all 162 golden tests failed on their digests. Every step count was the same as before. I recorded `test/fixtures/golden-kostka.json` again with a throwaway script, and the test's header and the README say when and why.

**Gotchas:** node/npx are not on PATH (use `PATH=/home/pwojcik/.local/node/bin:$PATH`); `npm test` takes about 5 minutes, so run it in the background; the golden fixture digests every step's simulated ms, breaks on any timing change, and has no recorder; `Runnable.node`/`.core` were also used by `wave()` and `ExecState.next`; the sandbox refuses `cd` combined with heredocs or complex git commands.

### Round 1: review of 7330a82..7330a82 (2026-11-28)

**Verdict:** Changes needed (1 blocking)

Checks, run in the worktree: the type check passes; `npm test` passes (422 of 422); `npm run build` passes. Two mutations were tried and reverted: giving `Node.cores` one more place than `cores` fails the criterion 1 test, and booking a table read on the disk instead of the network in fails the criterion 4 test.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | 2 cores, 6 threads: at most 2 do CPU work at once; `wait:cpu` | Met, tested | `test/cluster/node.test.ts`: "2 cores, 6 threads: at most 2 units do CPU work at once; the others wait for a core" (fails with one core too many) |
| 2 | network read and disk write don't wait for each other; two network reads do | Met, tested | `test/cluster/node.test.ts`: "a network read and a disk write at once don't wait for each other; two network reads do" (asserts the exact segments, including `wait:network`) |
| 3 | no core held during IO; 1 core, CPU runs during another's network read | Met, tested | `test/cluster/node.test.ts`: "a unit holds no core while it does IO: …" (it would fail if a unit held its core for the whole unit) |
| 4 | table read in `network_in`, on the network in, at the slower bandwidth | Met, tested | `test/cluster/node.test.ts`: "is counted in network_in, booked on the network in, and priced by the slower of storage and network" (fails when the read books the disk) |
| 5 | every `UnitFrame`'s segments well formed, waits named, 2 nodes × 2 cores, each engine | Met, tested | `test/execution/units.test.ts`: "<engine>: every unit's segments are in order, …", for every engine in the registry, on s1 (several pipelines or stages, both nodes) |
| 6 | under `cpu: "model"` same time each run, more nodes sooner, IO profile changes IO only; tests unchanged | Met, tested | `npm test`; the tests of these relations are not in the diff. The Spark test "tasks on one node wait for its network" changed `"wait"` to `"wait:network"`: a rename the new segment kinds force, and a stronger check. The golden fixture was recorded again: its step counts are all the same, only the digests (which hold the simulated ms) changed, which the spec's Compatibility allows. |
| 7 | timeline: a lane per thread, named by the engine, waits hatched by kind, legend | Met, not tested | I ran it in headless Chromium: sample loaded on the Tables tab, s1 on 2 nodes × 2 cores, slow IO. kostka: lanes "W0", "W1" and the legend. Spark: lanes "executor 0 · slot 0" … "executor 1 · slot 1", 38 `wait-disk` and 4 `wait-network` hatchings, the legend under the timeline. A test isn't practical: it is how the view draws, and the workbench has no DOM tests. |
| 8 | README cluster section; Spark tutorial "Side by side" | Met, not tested | Read: the README's cluster section has the resource table and a Threads bullet; the "Side by side" step no longer says slots run on cores or share one IO channel. Read in the source, not stepped through in the browser; the text is static. Some README edits are broken: finding 2. |
| 9 | same rows (SQLite), type check, tests, build | Met, tested | `test/api/sql-vs-sqlite.test.ts` passes; the type check, `npm test` and `npm run build` pass. |

#### Domain concepts

All of these are in `cluster/` (infrastructure) or the shared seam; the engines' domains change only comments and type names.

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Resource` (`src/cluster/resource.ts`) | added | ✓ | ✓: capacity, `book`, `forget`; invariants (never more than `capacity` at once, lanes never overlap) and the internal errors are stated | ✓ `test/cluster/resource.test.ts` |
| `Thread`, `Unit` (`src/cluster/thread.ts`) | added (Unit moved and changed) | ✓ | ✓: invariants stated; `readTable`, `network`, `disk` replace `io` | ✓ `test/cluster/node.test.ts` |
| `Node` (`src/cluster/node.ts`) | changed | ✓ | `forget` is new and untested: finding 1 | ✓ except `forget` |
| `NodeFrame` (`cores: number`, `threads`) | changed | ✓ | ✓ | ✓ "frame(): plain data …" |
| `UnitFrame.thread`, `SegmentKind`, `WaitFor` (`core/time.ts`) | changed / added | ✓ | ✓ | ✓ `test/execution/units.test.ts` |
| `tableReadCost` (`src/cluster/config.ts`) | added | ✓ | ✓ (a bandwidth of 0 is never the slower) | ✓ |
| `EngineViews.threadName` | added | ✓ | ✓ | checked in the browser (view only) |

#### Findings

1. **Blocking** (test): `src/cluster/node.ts:106` (`Node.forget`) and `src/cluster/loop.ts:119` (the loop calls it before every action)
   - **What:** forgetting old bookings is new behaviour, and nothing tests it. `Resource.forget` has a test, but no test checks that the loop makes every node's resources forget what ended before its time. If the call in `advance()` were removed, every test would still pass, and the lanes would grow without end.
   - **Why:** every new functionality is tested (review rule 6). The spec (Forgetting old bookings) makes this rule the safety of booking on other nodes in task 02, so it needs a test now.
   - **Do:** in `test/cluster/loop.test.ts`, run the harness on 2 nodes until the loop's time is past some `t` (say, after the second unit), then assert that `node.cores.book(t - 1, 1)` throws `/before/` on **both** nodes, including the one whose own threads did not run at that time. Also add one line to `test/cluster/node.test.ts` that `Node.forget(t)` makes each of its four resources refuse a booking before `t`.
2. **Should fix** (docs): `README.md`
   - **What:** some edits leave broken text:
     - line 718–720: a blank line after "`result_rows`; then" splits the sentence into two paragraphs;
     - lines 1016–1018: "…before the engine seam, and again when … (which changed the times), (`test/fixtures/golden-kostka.json`), on 1 and 2 cores" has two parentheses in a row and a stray comma; say "against a fixture (`test/fixtures/golden-kostka.json`), recorded before the engine seam and again when …";
     - line 523 ("threads that run units of work on them, … The API, the Session …") and the bullet at lines 983–984 ("is hatched, a pattern for each, with a legend. Plan, steps,\n trace, …") are not wrapped like the rest; line 869 breaks after "thread: CPU from".
   - **Why:** the README is the spec, read by someone learning (`AGENTS.md`, Writing).
   - **Do:** remove the blank line, fix the sentence, and rewrap these paragraphs to the file's width.
3. **Should fix** (code): `src/engines/kostka/sim.ts:474` and `src/engines/spark/sim.ts:469`
   - **What:** an object key is split from its colon across lines (`group` / `: \`P${u.pipeline}\``, `start_ms` / `: u.start / 1e6`). There are also stray blank lines: `src/engines/kostka/unit-context.ts:192` (inside `spillWrite`), `test/helpers/toy-engine.ts:106`, `test/cluster/loop.test.ts:32`, `src/ui/app/engines/spark/executors.tsx:63`.
   - **Why:** clarity beats cleverness; this looks like a broken edit and makes the reader stop.
   - **Do:** join each key with its value on one line, and remove the blank lines.
4. **Note** (docs): `src/ui/app/tutorial.tsx:334` and `:338` (the skew tutorial) still say "no other core can share its rows" and "every other core waits for it" about Spark tasks. With threads, it is the other slots (tasks) that wait, not cores. Consider "no other slot" and "every other slot". Not required by this task's criteria.
5. **Note** (test): the new internal checks `Thread.ended` ("is not running that unit", `src/cluster/thread.ts:68`) and `EventLoop.peek` ("thread … is on a node that is not in the loop", `src/cluster/loop.ts:105`) have no test. They guard against bugs and can't be reached from the public API in normal use, so a test is optional; the second is one line in `loop.test.ts` (a runnable whose thread is on a node not given to the loop).
6. **Note** (principle): the onion holds. `cluster/` imports no engine, the engines import `SegmentKind` from `core/time.ts` and not from `cluster/`, and the engines' domains change only comments. `Unit` reaching into `node.bytes` and the node's resources is inside `cluster/`, so that's fine.

### Round 2: answers to review 1 (2026-11-28)

(Written by the implementor; pasted by the orchestrator.)

Commit: `9cc9891`. The type check, `npm test` (425 pass, 0 fail) and `npm run build` pass.

1. **Blocking, fixed.** New test in `test/cluster/loop.test.ts`: "every node's resources forget what ended before the loop's time, also on a node that ran nothing". It runs a harness on 2 nodes where node 1 has no work, until the loop starts a unit at 20 ns. Then on both nodes, every one of the four resources refuses `book(19, 1)` (`/before 20 ns/`), and booking from 20 works. With the `forget` call in `advance()` commented out, this test fails (tried, then reverted). Also new in `test/cluster/node.test.ts`: "Node.forget(t): each of its four resources refuses a booking before t".
2. **Should fix, fixed.** In `README.md`: the blank line after "`result_rows`; then" is gone; the golden fixture sentence now reads "checked against a fixture (`test/fixtures/golden-kostka.json`), on 1 and 2 cores, recorded before the engine seam and again when nodes got threads and separate resources, which changed the times"; the engine overview, the settings bullet, Spark's "Time and the cluster" paragraph and the workbench bullet are rewrapped to the file's width.
3. **Should fix, fixed.** Rejoined `group: \`P${u.pipeline}\`` in `src/engines/kostka/sim.ts` and `start_ms: u.start / 1e6` in `src/engines/spark/sim.ts`. Removed the stray blank lines in `unit-context.ts` (`spillWrite`), `test/helpers/toy-engine.ts`, `test/cluster/loop.test.ts` and `spark/executors.tsx`. All of them came from my replace script, which left a trailing newline after the last replacement in each file.
4. **Note, done.** The skew tutorial now says "no other slot can share its rows" and "every other slot waits for it".
5. **Note, done.** `loop.test.ts` › "a runnable on a thread of a node the loop does not have is a bug" covers the check in `peek` (`/not in the loop/`). The "its rules" test in `node.test.ts` now calls `Thread.ended` with another thread's unit and expects `/not running that unit/`.
6. **Note:** nothing to change.

**Gotchas:** a replace script that splits old/new text on "\n===\n" leaves a trailing newline on the last pair, which breaks lines mid-statement, so check `git diff` for split lines after scripted edits; rewrapping one README line pushes overflow into the next line, so rewrap the whole paragraph.

### Round 2: review of 7330a82..9cc9891 (2026-11-28)

**Verdict:** Approved

Checks, run in the worktree at `9cc9891`: the type check passes; `npm test` passes (425 of 425); `npm run build` passes. One mutation was tried and reverted: removing `node.forget(a.at)` from `EventLoop.advance()` (`src/cluster/loop.ts:119`) fails the new test "every node's resources forget what ended before the loop's time, also on a node that ran nothing".

#### Earlier findings

1. **Resolved.** `test/cluster/loop.test.ts` now checks that the loop makes all four resources forget, on both nodes, including node 1, which ran nothing. It also checks that booking from the loop's time still works. `test/cluster/node.test.ts` › "Node.forget(t): each of its four resources refuses a booking before t" covers `Node.forget` on its own. The test fails without the call in `advance()` (mutation above).
2. **Resolved.** The README's broken paragraph, the fixture sentence and the badly wrapped lines (engine overview, settings bullet, Spark's time paragraph, workbench bullet) are fixed and rewrapped.
3. **Resolved.** The split keys in both `sim.ts` files are joined, and the four stray blank lines are gone. A scan of the whole diff found no other line that starts mid-statement.
4. **Resolved.** The skew tutorial now says "no other slot" and "every other slot".
5. **Resolved.** `loop.test.ts` › "a runnable on a thread of a node the loop does not have is a bug" tests the check in `peek`, and the "its rules" test in `node.test.ts` tests the check in `Thread.ended`.
6. Note; nothing to do.

#### Acceptance criteria

Same verdicts as round 1. The round 2 commit changes only tests, docs, formatting and two tutorial words, so none of the evidence changed.

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | 2 cores, 6 threads: at most 2 do CPU work; `wait:cpu` | Met, tested | `test/cluster/node.test.ts`: "2 cores, 6 threads: …" |
| 2 | network read and disk write don't wait for each other; two network reads do | Met, tested | `test/cluster/node.test.ts`: "a network read and a disk write at once …" |
| 3 | no core held during IO | Met, tested | `test/cluster/node.test.ts`: "a unit holds no core while it does IO: …" |
| 4 | table read in `network_in`, on the network in, at the slower bandwidth | Met, tested | `test/cluster/node.test.ts`: "… priced by the slower of storage and network" |
| 5 | every `UnitFrame`'s segments well formed, each engine, 2 × 2 | Met, tested | `test/execution/units.test.ts` |
| 6 | determinism, more nodes sooner, IO profile changes IO only; assertions unchanged | Met, tested | `npm test` (see round 1 for the renames and the golden fixture) |
| 7 | timeline lanes per thread, named by engine, hatched waits, legend | Met, not tested | checked in headless Chromium in round 1; round 2 does not touch the timeline. A test isn't practical: the workbench has no DOM tests. |
| 8 | README cluster section; Spark tutorial "Side by side" | Met, not tested | read again; the broken README text from round 1 is fixed. Static text, so a test isn't practical. |
| 9 | same rows (SQLite), type check, tests, build | Met, tested | `test/api/sql-vs-sqlite.test.ts`; all three checks pass |

#### Domain concepts

Same as round 1. `Node.forget` is now tested, so every concept added or changed has a clear purpose, a contract and unit tests.

#### Findings

No new findings.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-28 21:15 | 34 | 247k |
| 1 | review | 2026-11-28 21:50 | 13 | 152k |
| 2 | implement | 2026-11-28 22:03 | 13 | 29k |
| 2 | review | 2026-11-28 22:16 | 9 | 67k |
