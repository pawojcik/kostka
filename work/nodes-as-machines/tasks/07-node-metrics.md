---
id: 07-node-metrics
status: approved
depends_on: [02-transfers-book-both-ends, 04-engine-memory-managers]
origin: planned
---

# 07: Every node records its metrics over time

## Goal

Each node records every piece of work it books (resource, start, end, bytes, the step
it was booked in) and every change of its memory and disk accounts. `Node.metrics(at,
buckets)` returns, exactly as of step `at`, its CPU (busy cores of all cores), network
in and out and disk read and write (bytes per second), and memory and disk used, cut
into equal spans from 0 to the elapsed time. Every execution's state carries them for
every node, with 120 buckets. Serves **G5**.

## Context

- Spec: **Design → Metrics**, and **Failures and limits** (a query with no units).
- The bookings are made in `src/cluster/` (tasks 01 and 02), and the accounts are
  the node's (task 04). The step a booking belongs to is the step being recorded by
  the `History` (`src/cluster/loop.ts`) when it is made.
- A piece of work spreads its bytes evenly over its time. A span's memory and disk
  values are the highest in it.
- The state is built by each engine's `state(at)` from the history's frames: the
  metrics are added to each node's frame there, the same way for both engines (and
  the toy engine), with no engine computing them itself.
- The state is sent to the workbench for every step shown, so keep it small: 120
  buckets of 7 numbers per node.

## Acceptance criteria

1. For any execution and step, each node's series are exact: the CPU series times
   `cores` times the bucket length sums to the node's CPU time booked up to that
   step; the network-in series times the bucket length sums to its network-in bytes
   (the same for out, disk read and write); the memory series' highest value is the
   peak used up to that step. Checked by: a unit test in `test/cluster/`, and a test
   of both engines in `test/execution/`.
2. Work booked after step `at` doesn't show in the series of step `at`. Checked by: a
   unit test in `test/cluster/`.
3. Under `cpu: "model"`, two runs of the same query give the same metrics at every
   step. Checked by: a test in `test/execution/`.
4. A query on an empty table gives every node series of zeros. Checked by: a test in
   `test/execution/`.
5. `README.md`'s cluster section describes the metrics. Checked by: reading it.
6. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

### Round 1: implementation (2026-11-29)

Commit: `7a449b8` on branch `worktree-agent-aa5a8c0cf247def92`.

**Assumptions checked.** The worktree was made from an old commit (1b72c9f, before
tasks 01 to 06). It had no commits of its own, so I reset it to `main` (19cb0d8)
first. Everything else held:
- Bookings are made in `cluster/thread.ts` (`Unit.work`, `Unit.transfer`).
- The accounts are `Node.memory` and `Node.diskSpace` (`cluster/account.ts`).
- All three engines (kostka, Spark, toy) build `state(at).nodes` from
  `History.framesAt(at)`, and compute `elapsed_ms` the same way: the step's ms or
  the latest node clock, whichever is later.

**Design.**
- **New `cluster/metrics.ts`:** `MetricsLog` records bookings (`resource`, `start`,
  `end`, `bytes`, `step`) and account changes (`at`, `used`, `step`). Its
  `series(at, buckets, until, cores)` cuts them into `NodeMetrics`: `bucket_ms` and 7
  series (`cpu`, `network_in`, `network_out`, `disk_read`, `disk_write`, `memory`,
  `disk`).
- **The node owns a log:** threads call `node.booked(...)` for every piece of work,
  and a transfer is recorded on both nodes. Accounts tell the node of each change
  through a new `onChange` constructor argument. `Node.metrics(at, buckets, until)`
  hands the work to the log.
- **The step:** `History` calls `node.recording(steps.length)` after each `record`,
  and `recording(0)` at the start. So a booking belongs to the step being recorded
  when it is made.
- **The state:** `History.nodesAt(at)` and `History.elapsedAt(at)` add the metrics to
  every node's frame: 120 spans (`METRIC_BUCKETS`) from 0 to the elapsed time, the
  same spans for every node. kostka's, Spark's and the toy engine's `state(at)` use
  them, so no engine computes metrics itself.

**Departures from the design.**
- **`Node.metrics` takes a third argument, `until`:** the end of the spans. It is the
  execution's elapsed time, not one node's, so the charts share a time axis.
- **Metrics are not stored in the history's frames.** Those frames are a
  `NodeStatusFrame`, and `NodeFrame` extends it with `metrics`, added when a step is
  shown. The metrics depend on the elapsed time then, and computing them at every
  record would cost a pass over all bookings at every step.
- **When an account change happens:**
  - A change made by a unit happens at that unit's cursor (new `Thread.runningAt`).
  - A change made outside a unit happens at the loop's current time. `Node.forget`
    keeps that time; the loop already calls it with that time.
  - A change is never stamped before the previous one on the same account. Units run
    ahead of the loop on their own thread clocks, so time order is not the order the
    account sees. Stamping in order keeps the series the account's own: they never go
    over capacity, and their highest value is the account's `peak`, as criterion 1
    asks.
- **Work that takes no time** (the `none` IO profile) still records its bytes, in the
  span its instant falls in, so the byte sums stay exact.

**Criteria.**
1. `test/cluster/metrics.test.ts`, "they are exact: …": 2 nodes and 3 threads, with
   CPU work, table reads, a transfer, disk IO, and memory going up and down. It checks
   the series against the nodes' counters and peaks. Also
   `test/execution/metrics.test.ts`, "<engine>, a join on 2 nodes" and "<engine>, a
   sort that spills", at every step, for kostka and Spark: CPU against the units' cpu
   segments on that node, bytes against the frame's counters, and the memory and disk
   peaks against the frame's.
2. `test/cluster/metrics.test.ts`, "work booked after step `at` doesn't show in the
   series of step `at`".
3. `test/execution/metrics.test.ts`, "<engine>: under cpu: "model", two runs give the
   same metrics at every step".
4. `test/execution/metrics.test.ts`, "<engine>: a query on an empty table gives every
   node series of zeros".
5. `README.md`, cluster section: a new **Metrics** bullet (the 7 series in a table,
   why they are exact, how account changes are stamped). The History bullet now covers
   `nodesAt` and `elapsedAt`. The Layout line and the `ExecState` paragraph mention
   the metrics.
6. Type check, `npm test` (494 pass, 0 fail) and `npm run build` pass. Rows are
   unchanged: the change only records bookings and reads them back, so no booking or
   result changed. `test/execution/cluster.test.ts` now expects `metrics` among a
   node's frame fields, and compares the toy engine's frames without it.

Criteria changed: none.

**Gotchas.**
- `node` and `npm` are not on the PATH in a non-interactive shell here: they are in
  `~/.local/node/bin`.
- The worktree can start from a stale commit, not `main`: check `git log` first.
- kostka's sort with `memoryMB: 0.25` on 2 nodes fails with OutOfMemoryError (a sort
  buffer can't spill below its batch). With 0.5 MB it spills.
- `npm test` takes about 5.5 minutes on this machine.
- The sandbox blocks writing the task file in the main checkout, so the orchestrator
  pasted this Log entry.

**Files:**
- New: `src/cluster/metrics.ts`, `test/cluster/metrics.test.ts`,
  `test/execution/metrics.test.ts`
- Changed: `src/cluster/node.ts`, `src/cluster/thread.ts`, `src/cluster/account.ts`,
  `src/cluster/loop.ts`, `src/engines/kostka/sim.ts`, `src/engines/spark/sim.ts`,
  `test/helpers/toy-engine.ts`, `test/cluster/account.test.ts`,
  `test/execution/cluster.test.ts`, `README.md`

### Round 1: review of 7a449b8..7a449b8 (2026-11-29)

**Verdict:** Changes needed (1 blocking)

Checks: the type check, `npm run build` and `npm test` (494 pass, 0 fail) pass in the
worktree.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | each node's series are exact (CPU, the 4 byte series, the memory peak) | Met, tested | `test/cluster/metrics.test.ts`: "they are exact: CPU time, the bytes of every resource, and the memory peak, on 2 nodes with threads"; `test/execution/metrics.test.ts`: "<engine>, a join on 2 nodes: …" and "<engine>, a sort that spills: …", at every step, for kostka and Spark |
| 2 | work booked after step `at` doesn't show in step `at` | Met, tested | `test/cluster/metrics.test.ts`: "work booked after step `at` doesn't show in the series of step `at`" (CPU, network in and memory, step 0 against step 1) |
| 3 | under `cpu: "model"`, two runs give the same metrics at every step | Met, tested | `test/execution/metrics.test.ts`: "<engine>: under cpu: "model", two runs give the same metrics at every step" |
| 4 | an empty table gives every node series of zeros | Met, tested | `test/execution/metrics.test.ts`: "<engine>: a query on an empty table gives every node series of zeros", all 7 series, every step |
| 5 | `README.md`'s cluster section describes the metrics | Met | `README.md`, the **Metrics** and **History** bullets in the cluster section, the Layout line and the `ExecState` paragraph. They match the code |
| 6 | same rows as before; type check, tests, build pass | Met, tested | all checks pass; `test/api/sql-vs-sqlite.test.ts` passes unchanged. The change only records bookings and reads them back |

#### Domain concepts

The change is all in `cluster/` (infrastructure). The concepts it adds or changes:

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `MetricsLog`, `NodeMetrics`, `METRIC_BUCKETS` (`cluster/metrics.ts`) | added | ✓ | ✓ (exactness and monotone stamping stated; internal errors for a step going back and a bad booking) | ✓ |
| `Node.metrics`, `Node.booked`, `Node.recording`, `Node.now` | added | ✓ | when a change is stamped is stated, but not tested: finding 1 | partly: finding 1 |
| `NodeFrame` / `NodeStatusFrame` | changed / added | ✓ | ✓ | ✓ (`test/execution/cluster.test.ts`) |
| `Account` (`onChange`) | changed | ✓, header updated | ✓ | indirectly, by the memory series |
| `Thread.runningAt` | added | ✓ | ✓ | not tested: finding 1 |
| `History.nodesAt`, `History.elapsedAt` | added | ✓ | ✓ | ✓ |

#### Findings

1. **Blocking**: `src/cluster/node.ts:142` (`Node.now`), `src/cluster/thread.ts:68` (`Thread.runningAt`), `src/cluster/node.ts:137` (`loopTime`)
   - **What:** No test checks *when* an account change is stamped. The README and the
     header comments say a change made by a unit happens at that unit's time on its
     thread, and one made outside a unit at the loop's time. I changed `Node.now` to
     return `this.loopTime` even while a unit runs, and every test in
     `test/cluster/metrics.test.ts` and `test/execution/metrics.test.ts` still
     passed (17 of 17). So the memory and disk series could be drawn at the wrong
     times and no test would see it: only their highest values are checked.
   - **Why:** review rule "every new functionality is tested": both branches of
     `Node.now` are new behaviour, and the README states them.
   - **Do:** add a unit test in `test/cluster/metrics.test.ts` with one node and no
     engine. (a) Begin a unit at 0, `cpu(5e6)`, `memory.reserve(MB, …)`, end it;
     with spans of 1 ms up to 10 ms, assert the memory series is 0 in spans 0 to 4
     and `MB` from span 5 on. (b) Call `node.forget(7e6)` and then
     `memory.release(MB)` with no unit running; assert the series is `MB` up to span
     6 and 0 from span 7 on (or `MB` in span 7 too, if the change is inside it:
     match what `levels` does at a span's start).
2. **Note**: `README.md:796`
   - **What:** the edited line of the `ExecState` paragraph is much longer than the
     lines around it.
   - **Do:** rewrap the paragraph to the README's width.

### Round 2: answers to review 1 (2026-11-29)

Commit: `fd540e8` on branch `worktree-agent-aa5a8c0cf247def92`.

1. **Blocking (when account changes are stamped): fixed.** New test in
   `test/cluster/metrics.test.ts`: "an account change made by a unit happens at the
   unit's time; one made outside a unit, at the loop's time". One node, no engine.
   (a) A unit begins at 0, does `cpu(5e6)` and `memory.reserve(MB, …)`, then ends.
   With spans of 1 ms up to 10 ms, the memory series is 0 in spans 0 to 4 and `MB`
   from span 5 on. (b) `node.forget(7e6)`, then `memory.release(MB)` with no unit
   running: the series is `MB` in spans 5 and 6, and 0 from span 7 on. The change is
   right at span 7's start, so that span holds only the new level, as `levels` does.
   I checked that the test catches the reviewer's mutation: with `Node.now`
   returning `loopTime` while a unit runs, the test fails (9 pass, 1 fail); with the
   code restored, it passes. The file's header now lists this check.
2. **Note (README line width): fixed.** I rewrapped the `ExecState` paragraph to the
   README's width.

Checks: the type check passes, and `test/cluster/`, `test/execution/` and
`test/architecture.test.ts` pass (86 pass, 0 fail). The change is a test and README
text only, so I did not run the full `npm test` and the build again (round 1: 494
pass, build OK).

### Round 2: review of 7a449b8..fd540e8 (2026-11-29)

**Verdict:** Approved

Checks: the type check, `npm run build` and `npm test` (495 pass, 0 fail) pass in the
worktree.

#### Earlier findings

1. **Blocking (when account changes are stamped): resolved.** The new test in
   `test/cluster/metrics.test.ts`, "an account change made by a unit happens at the
   unit's time; one made outside a unit, at the loop's time", checks both branches of
   `Node.now`. I made `Node.now` return `loopTime` while a unit runs: that test
   failed (9 pass, 1 fail). With the code restored, it passes.
2. **Note (README line width): resolved.** The `ExecState` paragraph is rewrapped.
   Its last line is still long, but that line is the same on `main`, so it is
   outside this task.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | each node's series are exact | Met, tested | as in round 1: `test/cluster/metrics.test.ts` "they are exact: …"; `test/execution/metrics.test.ts` "<engine>, a join on 2 nodes" and "<engine>, a sort that spills" |
| 2 | work booked after step `at` doesn't show in step `at` | Met, tested | `test/cluster/metrics.test.ts`: "work booked after step `at` doesn't show in the series of step `at`" |
| 3 | `cpu: "model"`: same metrics in two runs | Met, tested | `test/execution/metrics.test.ts`: "<engine>: under cpu: "model", two runs give the same metrics at every step" |
| 4 | an empty table gives series of zeros | Met, tested | `test/execution/metrics.test.ts`: "<engine>: a query on an empty table gives every node series of zeros" |
| 5 | `README.md` describes the metrics | Met | the cluster section's **Metrics** and **History** bullets, and the `ExecState` paragraph |
| 6 | same rows; checks pass | Met, tested | all checks pass; `test/api/sql-vs-sqlite.test.ts` passes unchanged |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `MetricsLog`, `NodeMetrics`, `METRIC_BUCKETS` | added | ✓ | ✓ | ✓ |
| `Node.metrics`, `Node.booked`, `Node.recording`, `Node.now` | added | ✓ | ✓ | ✓ (now also when a change is stamped) |
| `NodeFrame` / `NodeStatusFrame` | changed / added | ✓ | ✓ | ✓ |
| `Account` (`onChange`) | changed | ✓ | ✓ | ✓ (through the memory series) |
| `Thread.runningAt` | added | ✓ | ✓ | ✓ (the new stamping test) |
| `History.nodesAt`, `History.elapsedAt` | added | ✓ | ✓ | ✓ |

#### Findings

No new findings.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-29 10:28 | 19 | 165k |
| 1 | review | 2026-11-29 10:47 | 7 | 78k |
| 2 | implement | 2026-11-29 10:55 | 2 | 10k |
| 2 | review | 2026-11-29 10:56 | 7 | 53k |
