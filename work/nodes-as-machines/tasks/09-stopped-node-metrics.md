---
id: 09-stopped-node-metrics
status: approved
depends_on: [07-node-metrics, 08-nodes-tab]
origin: "adhoc: 08's review found a stopped node still shows disk used, and its charts go on past the time it was stopped"
---

# 09: A stopped node does nothing more, in its frame and its metrics

## Goal

When `stopNode(n)` stops node *n* at time *t*, the node does nothing after *t*: its
memory and disk used drop to 0 at *t*, as the spec's **Failures and limits** says
("every block in its memory or on its disk is gone"), and no CPU, network or disk
work shows in its metrics after *t*. The Nodes tab's card and charts for a gone node
then show what the tutorial says: "Node 1 is gone … it will do nothing more". Serves
**G5** (metrics exactly as the units used them) and **G6**.

## Context

- Spec: **Design → Failures and limits** and **Design → Metrics**.
- Found by the review of task 08 (round 1, note 3): a gone node's card still shows
  disk used (for example 478 B), and the implementor of 08 saw a stopped node's charts
  go on past the stop. Units are booked ahead of the loop on their thread's clock
  (`src/cluster/thread.ts`), so work booked before the stop can end after it.
- The node accounts for memory and disk (`src/cluster/account.ts`, task 04); the
  metrics are recorded by `src/cluster/metrics.ts` (task 07); `stopNode` is in
  `src/cluster/` and each engine's `sim.ts`.
- Check first what happens to the work a stopped node had booked past *t*: its units
  are lost and done again elsewhere, so that work never happened on the stopped node.
  Decide whether to cut it from the node's log at *t* or to leave it out when the
  series are cut, and say why in the Log. Other nodes' metrics must not change: a
  transfer from the stopped node to another node that ends after *t* is a question to
  answer in the Log too.

## Acceptance criteria

1. After `stopNode(n)` at time *t*, node *n*'s frame shows 0 bytes of memory and disk
   used, at that step and every later one. Checked by: a unit test in `test/cluster/`
   and a test of both engines in `test/execution/` that stops a node holding blocks
   on its disk (a sort that spills, or shuffle files).
2. After the stop, node *n*'s series are 0 in every span that starts at or after *t*,
   for every metric, at every later step. Checked by: a unit test in `test/cluster/`
   with work booked past *t*, and the same engine test as criterion 1.
3. The nodes that were not stopped get the same metrics as before this change, and
   every query returns the same rows. Checked by: the existing metrics and recovery
   tests passing, and a check in the engine test that another node's series are those
   of a run with no change (or reasoned in the Log if that can't be compared).
4. `README.md`'s Metrics bullet says what a stopped node's series show. Checked by:
   reading it.
5. The type check, `npm test` and `npm run build` pass, and the Nodes tab shows a gone
   node with 0 disk used and flat charts after the stop, in a browser for both
   engines.

## Log

### Round 1: implementation (2026-11-29)

Commit: `98784f2` on branch `worktree-agent-a90f307d955861ecc`.

**Assumptions checked.** The worktree's branch started at `1b72c9f`, before tasks 01 to 08. It had no commits of its own and was an ancestor of `main`, so I fast-forwarded it to `main` (`5f09e10`) first. The rest of the context holds: units are booked ahead of the loop on their thread's clock (`src/cluster/thread.ts`), `loop.stop` returns the stop's time `at` (the next action's time), and kostka's `WorkerNode` and Spark's `Executor` ignore every command once gone (`worker.ts`, `executor.ts` `handle`). So nothing reserves or frees a gone node's accounts later. A probe: a sort that spills on 2 nodes, stopped after 2 steps, has t = 5.72 ms while the node's clock is at 7.40 ms.

**Design.**
- `Cluster.stop(n, at)` → `Node.stop(at)`. `Node.up` is now a getter, so the only way to stop a node is `stop`. `Node.stop` empties both accounts (`Account.clear()`: used goes to 0, the peak stays) and calls `MetricsLog.stopped(at)`. `loop.stop` passes its `at`.
- **Cut in the series, not in the log.** `MetricsLog` keeps the stop's time and the step it was recorded in. For the steps from the stop on, `series(at, …)` leaves out the work after t: a piece that starts at or after t is dropped, and one that spans t keeps its part before t (its bytes in proportion). Account changes from t on are dropped too, and the level falls to 0 at t. Why not cut the log: the steps before the stop showed the work booked past t, because that was what was known then. Cutting the log would rewrite those steps.
- **Work booked past t:** those units' events are sent at their end time (> t), so `loop.stop` drops them as lost and the engine runs the units again elsewhere. They never happened on the stopped node.
- **A transfer from the stopped node B to a reader on A that ends after t:** A's unit ran atomically before the stop and its rows count, so A's series keep the whole transfer. Only B's network out is cut at t. After the stop, B's network out and A's network in no longer match for that transfer. That is the price of meeting criteria 2 and 3 together.
- **Not changed:** a gone node's thread clocks, `busy_ms`, `time_ms`, byte counters and account **peaks** still count everything it did, including work booked past t. The elapsed time still uses its clocks. Changing these would change the other nodes' spans (criterion 3). So a gone node's "peak" on its card can be higher than what its chart shows after the stop.

**Criteria.**
1. `test/cluster/metrics.test.ts`:
   - "a node that is stopped → shows nothing after the time it was stopped …": the frames at steps 1 and 2 show 0 memory and 0 disk; step 0 still shows the 3 MB spill.
   - "a node is stopped once, and then its accounts hold nothing …".

   `test/execution/metrics.test.ts`, "<engine>: a node stopped while its disk holds blocks shows nothing after the stop …", for kostka and spark: a sort that spills (0.5 MB of memory), with a node holding disk blocks stopped after each of steps 1 to 11.
2. The same tests:
   - The unit test books CPU, a table read, a spill and a transfer past t = 10 ms. At steps 1 and 2 it checks that all 7 series are 0 in every span starting at or after t, and that the totals before t are exact.
   - The engine test checks all 7 series at every step from the stop on. It also asserts that at least one stop came while the node had work booked past t.
   - With the cut turned off, all three stop tests fail.
3. Other nodes:
   - The unit test checks that A's series are `deepEqual` at steps 0, 1 and 2, with the whole transfer in its network in.
   - The engine test checks that the nodes that are up keep exact series at every step, and that the rows equal a run with no stop.
   - I can't compare against a run without this change inside one build. But the change only touches the stopped node's own `MetricsLog` (`cut` is `Infinity` unless that node was stopped), and all existing metrics, recovery, golden and sql-vs-sqlite tests pass unchanged.
4. README: the Metrics bullet says what a stopped node's series and frame show, including the transfer case. The Failures bullet says its memory and disk are emptied.
5. Type check OK, `npm test` 510/510, `npm run build` OK.
   - Browser: Chrome was not connected, so I drove headless Chromium over CDP against `npm run dev`. I loaded the sample on the Tables tab, then ran `select * from orders order by amount, id` with 512 KB of memory and the cost model. Then Wave, the Nodes tab, and Stop on a node that held disk blocks.
   - kostka: node 0 held 323 KB on disk. After Stop it shows gone, with disk 0 B and memory 0 B.
   - Spark: node 1 held 325.5 KB on disk. After Stop it shows gone, with disk 0 B.
   - After Run to the end, the gone node's four charts are flat from the stop (about 7 ms) to the end (32 or 33 ms). The other node goes on, and the query returns 20,000 rows.

Criteria changed: none.

**Gotchas.**
- The worktree was made from an old commit (before tasks 01 to 08), not from `main`. Check `git log -1` against `main` first.
- `npm` and `node` are not on the PATH in a non-login shell. They are in `/home/pwojcik/.local/node/bin`.
- A stop right after the first step comes at t = 0: the loop is still at 0, while the first units ran ahead. A test that stops "as soon as a node has disk blocks" only checks the trivial case where everything is cut. Stop at several steps, and assert that one of them had work past t.
- While `npm test` runs (about 6 minutes), the dev server takes about 8 s to answer a request.
- This agent's sandbox refuses writes to the main checkout, so it could not write the task's Log there.

### Round 1: review of 98784f2..98784f2 (2026-11-29)

**Verdict:** Changes needed (1 blocking)

Checks: the type check, `npm test` (510/510) and `npm run build` pass in the worktree.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | a stopped node's frame shows 0 memory and disk used from the stop on | Met, tested | `test/cluster/metrics.test.ts`: "a node that is stopped → shows nothing after the time it was stopped …", "a node is stopped once …"; `test/execution/metrics.test.ts`: "<engine>: a node stopped while its disk holds blocks shows nothing after the stop …" (kostka and spark) |
| 2 | its series are 0 in every span from t on, every metric, every later step | Met, tested, but the series before t are now wrong | the same tests; see finding 1 |
| 3 | the other nodes' metrics and the rows don't change | Met, tested | unit test: A's series `deepEqual` at steps 0 to 2; engine test: `exact(…, up = true)` at every step and rows equal to a run with no stop; existing metrics, recovery and sql-vs-sqlite tests pass |
| 4 | README's Metrics bullet says what a stopped node's series show | Met | `README.md`, Metrics and Failures bullets, read |
| 5 | checks pass; Nodes tab shows a gone node with 0 disk and flat charts | Met for the checks; browser not re-checked by me | the implementor's headless run is described in the Log; I'll check it in the browser on the re-review |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Node.stop(at)`, `Node.up` (getter) | changed | ✓ | ✓ (throws on a second stop) | ✓ |
| `Account.clear()` | added | ✓ | stamps its change at the wrong time: finding 1 | ✓ (used 0, peak kept) |
| `MetricsLog.stopped(at)` and the cut in `series` | added | ✓ | ✓ | the level before t is not checked: finding 1 |
| `Cluster.stop(n, at)` | changed | ✓ | ✓ | ✓ |

#### Findings

1. **Blocking**: `src/cluster/node.ts:124-129` (`Node.stop`) with `src/cluster/account.ts:88-91` (`Account.clear`) and `src/cluster/metrics.ts:111-115` (`changed`)
   - **What:** `clear()` calls `onChange(0)`, which `Node` stamps at `this.now`. During a stop no unit runs, so `now` is the loop's time, and `changed` raises it only to the last change's time. Both are usually earlier than t (the loop's `at` is the next event's time). So the change "0 bytes used" lands before t, passes the `c.at < cut` filter in `levels`, and the memory and disk series drop to 0 before the node was stopped. Probe: a unit on a 1-core node reserves 2 MB at 5 ms and runs to 15 ms; `stop(10e6)` in step 1; `metrics(1, 20, 20e6).memory` is `0 0 0 0 0 2 0 0 0 …`. Spans 6 to 9 (6 to 10 ms) should hold 2 MB, as they do at step 0. The unit test misses it because it only checks `Math.max(...m.memory)`.
   - **Why:** G5 (metrics exactly as the units used them) and criterion 2's "what came before it is still there, exactly". The cut must change only what is at or after t.
   - **Do:** make the clear's change land at t, or not at all. For example, in `Node.stop`, record nothing from the clear (the cut in `levels` already adds the drop to 0 at t), or stamp it at `at` (a `clear` that takes no callback, plus `log.changed(kind, at, 0)`). Then in "a node that is stopped → shows nothing after …", assert that B's memory series at steps 1 and 2 equal step 0's in every span that ends before t (and 2 MB in the spans from 8 ms to t). Add the same for the disk with a reservation made before t. In the engine test, assert that the gone node's memory and disk series at each step from the stop equal those of the step before the stop in every span that ends before t.
2. **Note**: `src/cluster/node.ts:90-129`: a gone node's clock, `busy_ms`, `time_ms` and byte counters still count the work booked past t, and the elapsed time still uses its clocks. The Log reasons this out (changing them would move the other nodes' spans); it's out of this task's scope, and the README says the steps before the stop show what was known then. Fine as it is, but the card's numbers and its flat charts can disagree for a learner; a sentence in the README's Nodes tab text could say so.

### Round 2: answers to review 1 (2026-11-29)

Commit: `0218c61`.

1. **Blocking: fixed.** The drop to 0 had been stamped at the loop's time. It now lands at the stop's time.
   - **The fix:** `Account.clear()` no longer calls `onChange`. During a stop no unit runs, so the account can't tell when the stop happened. `Node.stop(at)` now records the drop itself, with `log.changed("memory", at, 0)` and `log.changed("disk", at, 0)`. Those changes are at or after t, so `levels` filters them out, and the cut adds the drop to 0 at t. Every change before t keeps its level up to t. The header comments of `account.ts` and `node.ts` say so.
   - **New test (`test/cluster/metrics.test.ts`):** "a node that is stopped → its memory and disk drop to 0 at the stop's time, not at the loop's earlier time". It is the reviewer's probe: 2 MB of memory and 1 MB of disk from 5 ms, a unit to 15 ms, and a stop at 10 ms. It checks both series span by span at steps 0 and 1.
   - **Stronger test, same suite:** in "shows nothing after the time it was stopped …", B now also holds 1 MB of disk space from 8 ms. At steps 1 and 2 the test checks three things. Every span that ends by t equals step 0's, for all 7 series. Memory is 2 MB and disk 1 MB in every span from 8 ms up to the one holding t. And the highest disk value is 1 MB (the spill came after t).
   - **Engine test (`test/execution/metrics.test.ts`):** at the first step from the stop, every span of the gone node that ends by t equals that span in the step before the stop, for all 7 series. This holds when the two steps have the same spans, and the test asserts that at least one stop was compared that way.
   - **Mutation check:** I put back the old `clear()` that calls `onChange(0)`. Both cluster tests and both engine tests failed. With the fix they pass.
2. **Note: done.** The README's Nodes tab text now says that a gone node's charts are flat from its stop on. Its card's numbers (busy time, bytes moved, peaks) still count the work its units had done ahead of the stop.

Checks: the type check and `npm run build` pass; `npm test` passes 511/511, run in the foreground. The browser was not re-checked: the change only moves when the drop to 0 is stamped, which shows in the memory and disk charts before the stop.

### Round 2: review of 98784f2..0218c61 (2026-11-29)

**Verdict:** Approved

Checks, run by me in the worktree: the type check passes, `npm test` passes 511/511, `npm run build` passes.

**Earlier findings.**
1. **Blocking: resolved.** `Account.clear()` no longer calls `onChange` (`src/cluster/account.ts:88-94`). `Node.stop(at)` records the drop with `log.changed(kind, at, 0)` (`src/cluster/node.ts:124-134`). `changed` stamps it at `at` or later, so `levels` filters it out (`c.at < cut`), and the cut's own change at t brings the level to 0. Every change before t keeps its level up to t. The new test "its memory and disk drop to 0 at the stop's time, not at the loop's earlier time" is my probe, checked span by span. I put back `this.onChange(0)` in `clear()`: 2 tests of `test/cluster/metrics.test.ts` failed. I reverted it.
2. **Note: done.** The README's Nodes tab text says that a gone node's charts are flat from its stop on, and that its card's numbers still count the work done ahead of the stop.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | a stopped node's frame shows 0 memory and disk used from the stop on | Met, tested | `test/cluster/metrics.test.ts`: "a node that is stopped → shows nothing after the time it was stopped …", "… a node is stopped once …"; `test/execution/metrics.test.ts`: "<engine>: a node stopped while its disk holds blocks shows nothing after the stop …" (kostka and spark) |
| 2 | its series are 0 in every span from t on, every metric, every later step; what came before is unchanged | Met, tested | the same tests. The spans that end by t are now compared with the step before the stop, for all 7 series, in the unit test and the engine test (`compared > 0` is asserted). Also the new test "its memory and disk drop to 0 at the stop's time …" |
| 3 | the other nodes' metrics and the rows don't change | Met, tested | unit test: A's series `deepEqual` at steps 0 to 2; engine test: the up nodes' series are exact at every step, and the rows equal a run with no stop; the existing metrics, recovery and sql-vs-sqlite tests pass |
| 4 | README's Metrics bullet says what a stopped node's series show | Met | `README.md`: the Metrics, Failures and Nodes tab text, read |
| 5 | checks pass; Nodes tab shows a gone node with 0 disk and flat charts | Met; the browser part not re-run by me | the checks: run by me. The browser: the implementor's round 1 headless run for both engines. Round 2 changes no UI code, only when the drop to 0 is stamped, and that is proved by unit tests. The view's logic (the frame and the series) is tested in both engines. |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Node.stop(at)`, `Node.up` (getter) | changed | ✓ | ✓ (throws on a second stop; records the drop at `at`) | ✓ |
| `Account.clear()` | added | ✓ (the comment says why it doesn't call `onChange`) | ✓ | ✓ |
| `MetricsLog.stopped(at)` and the cut in `series` | added | ✓ | ✓ | ✓ (the levels before t are checked now) |
| `Cluster.stop(n, at)` | changed | ✓ | ✓ | ✓ |

#### Findings

3. **Note**: `src/cluster/node.ts:132-133`. The two `log.changed(…, at, 0)` calls never show in a series: they are at or after the cut, so `levels` filters them out, and the cut adds the drop itself. They keep the log a true record of what happened, which is fine. If you touch this code again, say that in the comment, so a reader doesn't look for where they take effect.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-29 12:38 | 29 | 199k |
| 1 | review | 2026-11-29 13:07 | 9 (stalled 8.5 h) | 66k |
| 2 | implement | 2026-11-29 21:47 | 9 | 19k |
| 2 | review | 2026-11-29 21:56 | 12 | 61k |
