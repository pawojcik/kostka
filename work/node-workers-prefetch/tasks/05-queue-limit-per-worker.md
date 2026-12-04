---
id: 05-queue-limit-per-worker
status: approved
depends_on: [04-one-worker-per-node, 11-prose-line-width-check]
origin: planned
---

# 05: The coordinator gives a worker at most 2 × cores splits, across pipelines

## Goal

The coordinator's queue limit is per worker across all pipelines, `2 × cores` (one
running and one next per core), and both sides assert it. The protocol's commands and
events are unchanged. Serves G3.

## Context

- Spec: "The coordinator: 2 × cores splits per worker", "Failures and limits".
- Code: `Coordinator.fill` and `queuedOn` in
  `src/engines/kostka/coordinator/coordinator.ts` (`settings.queueDepth`), `sim.ts`
  (`queueDepth: 2`), the worker's `AddSplits` handling, `trace.ts` (`queueDepth`).
- Room is given to ready pipelines in the order they became ready (spec non-goal:
  no new priority).
- The model already has this limit (task 03): the traces that task 03 put in
  `KNOWN_TRACES` for the per-pipeline queue should now be accepted; remove them from
  `KNOWN_TRACES` and `KNOWN.md` if they are. If they are still rejected for another
  reason, say why in the Log (task 07 finishes trace validation).
- Step counts and times change: the golden fixture is recorded again after checking.
- `README.md`: Assignment and the `AddSplits` row (no more "k = 2 per pipeline").

## Acceptance criteria

1. No worker ever has more than `2 × cores` splits queued or running, across
   pipelines, at any step: the worker asserts it on `AddSplits`, the coordinator before
   sending it. Checked by: a test that runs TPC-DS X1 at scale 0.01 on 2 nodes with 2
   cores and checks every step's state, and a unit test where a third pipeline
   becomes ready while the worker is full.
2. A test that gives a worker one split too many fails the worker's assertion.
   Checked by: a test in `test/engines/kostka/worker/`.
3. Every `sql-vs-sqlite` configuration and the recovery tests give SQLite's rows.
   Checked by: the full tier on CI.
4. `KNOWN_TRACES` has no entry for the per-pipeline queue. Checked by:
   `npm run tla -- --traces` on CI.
5. The type check and `npm test` pass; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-04)

Commit `562d19c` on `task/node-workers-prefetch/05-queue-limit-per-worker`. CI on it
passed (every job, the full tla tier included):
https://github.com/pawojcik/kostka/actions/runs/47284636875

What changed:

- `Coordinator.fill` counts what the worker holds across all pipelines (`heldBy`:
  splits queued on it, not reported done) against `queueDepth`, and throws an
  internal error before sending an `AddSplits` that would go over it. `dispatch`
  gives the room to the running pipelines in the order they became ready
  (`readyAt`, then index; a pipeline running again after a recovery keeps its
  place). A `SplitDone` still refills its own pipeline first, as before.
- `sim.ts` sets `queueDepth` to `2 × cores` and gives the worker the same limit
  (`WorkerNode.maxSplits`, a new constructor argument). The worker asserts it on
  each `AddSplits` (`held() + splits > maxSplits` throws an internal error).
- **A bug found on the way** (the traces showed it once the limit matched): the
  worker started the split that arrived first by `at`, and on a tie (splits of two
  pipelines sent at the same time, as in one `WorkerGone` step) it took the
  pipeline whose queue was made first, not the split sent first. The model's
  `Start` takes the oldest in the queue, so 5 runs were rejected (shuffle_join
  stops 36, 48, 57, 75; broadcast_limit stop 36). `Work` now has an `order` (a
  counter per worker) and `next()` compares it. Unit test added.
- `KNOWN_TRACES` is empty and `QUEUE_PER_PIPELINE` gone; `tla/KNOWN.md` says no run
  is rejected now. Local `npm run tla -- --traces`: 58 runs, all accepted, both bad
  traces rejected at their records (5 min 8 s on the Pi).
- Workbench: the Query state's Cluster card shows a worker's queued splits by
  pipeline, then its free places (2 × cores in all), instead of k slots per
  running pipeline. Checked in headless Chromium (sample loaded on the Tables tab,
  "revenue per city", 6 steps): W0 showed P1 splits 1 and 2; W1 showed P1 split 3
  and one free place; the note says "at most 2 splits queued per worker, of every
  pipeline".
- Docs: README (Workers, the `AddSplits` row, Assignment, `SplitDone`, the model
  section's "will set" and the known-runs paragraph), `engine.ts`'s `assign` doc,
  the tutorial's "Handing out splits", headers of coordinator, worker, sim, trace,
  golden test.
- Golden fixture recorded again: every digest changed (the `assign` step's text now
  says what the worker holds: "W0 holds 2 of its 2 splits at most (1 of P1)"); 156
  of 162 entries kept their step counts; 6 changed: 1 on 1 core (the 3-way join on
  4 nodes, 211 -> 214) and 5 on 2 cores (fewer steps: a worker now holds 4).

Criteria:

1. `test/engines/kostka/execution.test.ts`, "TPC-DS X1 at scale 0.01 on 2 nodes of 2
   cores: no worker holds more than 4 splits at any step, across pipelines" (full
   tier only: loading TPC-DS at 0.01 takes about 26 s on the Pi, 26.5 and 26.2 s in
   two runs; 4.5 s on CI). Every step's worker frame (queued + running) and the
   coordinator's queued count are at most 4; it asserts a worker was full and held
   splits of two pipelines at once. Before the change the same check found 6.
   `test/engines/kostka/coordinator/coordinator.test.ts` (new): three build scans
   ready at once, `queueDepth` 2, one worker: P0 and P1 get a split each, P2's
   waits; P0's `SplitDone` gives P2 the place. With room counted per pipeline again
   (one line), both tests fail (the coordinator's own assertion fires: "the
   coordinator would give W0 1 split of P2 while it holds 2"). The protocol test now
   checks the per-worker count (at most 2 on 1 core) and that a worker was full.
2. `test/engines/kostka/worker/worker.test.ts`, "a worker given one split too many
   fails its assertion": 2 then 1 more, and 3 in one `AddSplits`. Fails with the
   check removed.
3. Full tier on CI: test (kostka-and-the-rest) 490 of 490, spark, loaders passed.
4. `KNOWN_TRACES` is `[]`; CI's `tla (--traces)` passed.
5. Type check, `npm run test:changed -- main` (285 tests), `npm run build`,
   `npm run lint:prose` pass here; CI green on `562d19c`.

Criteria changed: none. Departures: none from the spec; the worker's start order
fix is extra, needed for criterion 4.

Gotchas:

- The protocol test's join can't show the limit across pipelines: P1 (the probe
  scan) waits for P0's runtime filter keys, so no two pipelines run at once there.
- The worktree guard refuses `git diff ...; other command` chains and `cd x && git`;
  run git alone.
- Headless Chromium took about 15 s to open its debugging port on the Pi; the
  sample's load button is disabled for a few seconds after the page loads.

### Round 1: review of 562d19c (2026-12-04)

**Verdict:** Changes needed (2 blocking)

**CI:** https://github.com/pawojcik/kostka/actions/runs/47284636875 on `562d19c`:
passed (the X1 test, the coordinator test and the worker test ran in
`test (kostka-and-the-rest)`; `tla (--traces)` accepted every trace).

Here: the type check, `npm run build` and `npm run test:changed -- main` (285 of
285) pass.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | at most 2 × cores per worker at every step; both sides assert it | Not met | the X1 test (`test/engines/kostka/execution.test.ts`, "TPC-DS X1 at scale 0.01 …") proves the step invariant, and the coordinator asserts it; the worker's assertion does not count running splits (finding 1); the unit test has no pipeline that becomes ready *later* while the worker is full (finding 2) |
| 2 | one split too many fails the worker's assertion | Met, tested | `test/engines/kostka/worker/worker.test.ts`: "a worker given one split too many fails its assertion" (only with nothing running: see finding 1) |
| 3 | sql-vs-sqlite and recovery give SQLite's rows | Met, tested | full tier on CI, run above |
| 4 | `KNOWN_TRACES` has no per-pipeline entry | Met, tested | `tools/tla.mjs`: `KNOWN_TRACES = []`; CI's `tla (--traces)` accepted all |
| 5 | type check, `npm test`, CI | Met, tested | run above; checks here |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `CoordinatorSettings.queueDepth` (per worker, across pipelines) | changed | ✓ | ✓ | ✓ for the limit; the order of pipelines is not: finding 2 |
| `WorkerNode.maxSplits`, `held()` | added | ✓ | `held()` says it counts every split the worker holds, but not the running ones: finding 1 | ✓ for queued splits only |
| `Work.order` | added | ✓ | ✓ | ✓ ("splits of two pipelines that arrive at the same time …") |

#### Findings

1. **Blocking**: `src/engines/kostka/worker/worker.ts:195` and `:228` (`held()`)
   - **What:** the worker's assertion counts only its queued splits. A split leaves
     its queue when `run` starts it, and in the simulation it runs at once but
     ends later: its `SplitDone` waits in the loop until `end`
     (`sim.ts:335`, `drain`). An `AddSplits` that arrives between a split's start
     and its end does not count that split. So on 2 cores the worker accepts up to
     4 queued splits plus 2 running, 6 in all, without failing. The comment on
     `held()` ("when a command arrives every split the worker holds is in a queue")
     is wrong for the same reason.
   - **Why:** criterion 1 and the spec ("Failures and limits") say the worker
     asserts "queued or running"; the README (Workers) says it too. AGENTS.md:
     check a fact on both sides of a boundary, the same fact.
   - **Do:** have the worker keep the end time of each split it ran (`run` already
     returns `end`), and make `held(now)` count the queued splits plus the runs
     whose end is after `now`; check `held(now) + cmd.splits.length` in
     `AddSplits` (the coordinator, which counts splits not reported done, stays
     the stricter side). Fix `held()`'s comment. Add a test in
     `test/engines/kostka/worker/worker.test.ts` that runs one split on a worker of
     `maxSplits` 2 (through a `SimExecution` stepped until the first split ran, or
     with ports whose `begin` lays the split out to end at, say, 10), then sends 2
     more splits at a time before that end and expects the assertion; and one at
     or after the end that is accepted.
2. **Blocking**: `src/engines/kostka/coordinator/coordinator.ts:352` (the `readyAt`
   sort in `dispatch`)
   - **What:** giving room to pipelines "in the order they became ready" is new
     behaviour with no test. I swapped the sort to index first
     (`a.index - b.index || readyAt(a) - readyAt(b)`): `coordinator.test.ts`,
     `execution.test.ts` and `golden.test.ts` all still pass. In the unit test the
     three pipelines become ready at the same step, so it only checks the index
     tie-break; criterion 1 asks for "a third pipeline [that] becomes ready while
     the worker is full". The "keeps its place after a recovery" case is untested
     too.
   - **Why:** review-task: every new behaviour is tested; a test must fail when the
     rule it is for is removed (AGENTS.md, Code and tests).
   - **Do:** add a test to `test/engines/kostka/coordinator/coordinator.test.ts`
     with a plan where a lower-numbered pipeline becomes ready after a
     higher-numbered one (for example a `union all` of two broadcast joins: the
     first probe becomes ready after the second build), a worker full
     (`queueDepth` 2) when the later one becomes ready, and assert that a freed
     place goes to the pipeline ready first, not the lower number. Check that it
     fails with the sort swapped as above. If no plan can make ready order differ
     from index order, say so in the Log, drop the sort and state that invariant
     in `dispatch`'s comment instead.
3. **Note**: `src/ui/app/engines/kostka/state.tsx:95`
   - **What:** `state.queue_depth ?? 2` falls back to the old per-pipeline 2;
     `sim.ts:592` always sets `queue_depth`, so the fallback is dead and would be
     wrong on 2 cores.
   - **Do:** use `state.queue_depth` alone.

### Round 2: answers to review 1 (2026-12-04)

Commit `e0d58e8` on `task/node-workers-prefetch/05-queue-limit-per-worker`. CI:
https://github.com/pawojcik/kostka/actions/runs/47286598013

1. **Blocking (fixed):** the worker now counts the splits it ran until their end.
   `WorkerNode.run` keeps each run's end (`ends`, ns); `held(now)` counts the
   queued splits plus the runs whose end is after `now`, and `AddSplits` checks
   `held(now) + splits` against `maxSplits`. Ends at or before a new run's start
   are dropped (runs start in time order). `ends` is bounded too: after a run, more
   than `maxSplits` entries throws an internal error. `held`'s comment now says
   why a split counts after it left its queue. New test in
   `test/engines/kostka/worker/worker.test.ts`, "a split it ran counts until its
   end: one too many while it runs fails the assertion, after its end it fits": 1
   node of 1 core, stepped until the first split ran; `held` is 2 at its start and
   at `end - 1`, 1 at `end`; an `AddSplits` of 1 at `end - 1` throws, at `end` it
   is taken. Removed the running count from `held`: that test fails. Removed the
   drop of past ends: the bound assertion fails 3 tests of `execution.test.ts`.
2. **Blocking (fixed):** new test in
   `test/engines/kostka/coordinator/coordinator.test.ts`, "the room goes to the
   pipelines in the order they became ready, not by their number": P0 (pre-aggregate
   of s2, 1 file) and P2 (scan of s4, 4 files) are ready at the start; P0's split and
   one of P2's fill the worker (`queueDepth` 2); P0's `SplitDone` (with a piece)
   makes P1 ready while P2's split is still held, and the freed place goes to P2,
   ready first, not P1. With the sort swapped to index first, as the review did,
   the test fails. The tie-break `|| a.index - b.index` was removed: the sort is
   stable over the plan's order, so it changed nothing (removing it failed no
   test); the comment says so. The "keeps its place after a recovery" claim was
   removed from `dispatch`'s comment: it describes existing recovery code (which
   does not touch `readyAt`), not a rule of this change.
3. **Note (fixed):** `state.tsx` uses `state.queue_depth` alone.

Every other rule the diff adds, removed one at a time:

- room per worker across pipelines (`fill`): the coordinator tests fail (round 1).
- worker's `AddSplits` check: "a worker given one split too many" fails (round 1).
- `Work.order` in `next()`: "splits of two pipelines that arrive at the same time"
  fails (round 1).
- `maxSplits` = 2 × cores in `sim.ts`: "it may hold 2 × cores splits" fails.
- the constructor's refusal of a limit below 1 or not whole: now tested (0, 1.5).
- The coordinator's assertion before sending, the bound on `ends` and the
  `readyAt === null` check are assertions that cannot fire while the rules hold;
  each was seen firing with its rule broken (round 1: the coordinator's, with room
  counted per pipeline; here: the bound, with the drop of past ends removed).

Checks here: type check, `npm run test:changed -- main` (287 of 287),
`npm run lint:prose`, `npm run build`. The golden fixture is unchanged (no change
in behaviour: the coordinator, which counts splits not reported done, was already
the stricter side).

### Round 2: review of 562d19c..e0d58e8 (2026-12-04)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47286598013 on `e0d58e8`:
passed.

Here: the type check, `npm run build` and `npm run test:changed -- main` (287 of
287) pass.

Earlier findings:

1. **Resolved.** `WorkerNode.run` (`src/engines/kostka/worker/worker.ts:272`) keeps
   each run's end, and `held(now)` (`:232`) counts the queued splits plus the runs
   whose end is after `now`; `AddSplits` checks `held(now)`. The comment on `held`
   is true now. With the count of running splits removed, the new test "a split it
   ran counts until its end …" fails (checked here). The bound on `ends` is stated
   and asserted.
2. **Resolved.** "the room goes to the pipelines in the order they became ready,
   not by their number" in `test/engines/kostka/coordinator/coordinator.test.ts`
   makes P1 ready after P2 while the worker is full. With the sort swapped to index
   order, it fails (checked here). The removed tie-break is fine: `Array.sort` is
   stable, and the comment says the plan's order breaks ties.
3. **Resolved.** `state.tsx` uses `state.queue_depth` alone.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | at most 2 × cores per worker at every step; both sides assert it | Met, tested | `test/engines/kostka/execution.test.ts`: "TPC-DS X1 at scale 0.01 on 2 nodes of 2 cores …"; `coordinator.test.ts`: "the room goes to the pipelines in the order they became ready …" (a pipeline ready later while the worker is full); `worker.test.ts`: "a split it ran counts until its end …" |
| 2 | one split too many fails the worker's assertion | Met, tested | `worker.test.ts`: "a worker given one split too many fails its assertion", and the running case above |
| 3 | sql-vs-sqlite and recovery give SQLite's rows | Met, tested | full tier on CI, run above |
| 4 | `KNOWN_TRACES` has no per-pipeline entry | Met, tested | `tools/tla.mjs`: `KNOWN_TRACES = []`; CI's `tla (--traces)` passed |
| 5 | type check, `npm test`, CI | Met, tested | run above; checks here |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `CoordinatorSettings.queueDepth` (per worker, across pipelines) | changed | ✓ | ✓ | ✓ |
| `WorkerNode.maxSplits`, `held(now)`, `ends` | added | ✓ | ✓ | ✓ |
| `Work.order` | added | ✓ | ✓ | ✓ |

#### Findings

None new.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 04:32 | 26 (plus about 170 paused at the usage limit) | 231k |
| 1 | review | 2026-12-04 07:57 | 4 | 101k |
| 2 | implement | 2026-12-04 08:01 | 11 | 30k |
| 2 | review | 2026-12-04 08:11 | 2 | 61k |
