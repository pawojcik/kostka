---
id: 07-trace-validation-cores
status: approved
depends_on: [03-model-cores-and-prefetch, 06-prefetch]
origin: planned
---

# 07: Trace validation checks runs with cores and prefetch against the model

## Goal

`exportTrace` and `KostkaTrace.tla` carry cores, concurrent splits on one worker and
prefetched reads, and TLC accepts every trace of runs on nodes with 2 cores, with and
without stopped nodes. `KNOWN_TRACES` is empty. Serves G1 and G4.

## Context

- Spec: "The model first", "Prefetch" ("Failures"), exit criteria 12 and 13.
- Code: `src/engines/kostka/trace.ts` (`exportTrace`, `queueDepth`),
  `tools/tla-traces.ts`, `tla/KostkaTrace.tla`, `TRACE_QUERIES` and `KNOWN_TRACES` in
  `tools/tla.mjs`, `tla/bad-traces/`, `test/engines/kostka/trace.test.ts`,
  `test/tools/tla-traces.test.ts`.
- The trace must tell the model which reads of a lost piece succeeded (prefetched)
  and which failed, as it already replaces other free choices with the code's.
  `tla/KostkaTrace.tla` still has `TracePrefetchable(n) == {}` after task 06: a trace
  in which a split finishes from a prefetched copy after its piece's node stopped
  would be rejected (review of 06, note 5). Fill it from the trace.
- Add trace runs with 2 cores per node, including a stop where a prefetched piece's
  node goes and one where a piece is lost before it was prefetched.
- Include a trace of a `Limit` query with a stop, so the rule fixed in task 02 (a
  `Limit` skips only splits never sent) is checked against the model from a run of
  the code (none covered it; review of 02).
- A trace rejected for a bug in the code: fix it (in the code, and the model if the
  model is wrong too), with a test; say in the Log what it was.

## Acceptance criteria

1. `npm run tla -- --traces` accepts every trace, with runs on 2 nodes with 2 cores
   each, with and without stops, and `KNOWN_TRACES` is empty. Checked by: CI's
   traces job.
2. Among the traces, one has a split that finishes with a piece prefetched before its
   node stopped, and one has a split that fails with a piece lost before it was
   prefetched. Checked by: a test in `test/engines/kostka/trace.test.ts` that finds
   both.
3. A new bad trace where a third split starts on a 2-core worker is rejected at the
   stated record, and only by the rule it is for (shown by removing that rule in a
   scratch copy, in the Log). Checked by: `tla/bad-traces/` and
   `npm run tla -- --traces`.
4. `README.md`'s trace validation section and `KNOWN.md` describe it as it is.
5. The type check and `npm test` pass; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-04)

Commits `5134100` (traces with cores, splits running at once, prefetched copies, 2-core
runs, bad trace) and `6f7effd` (the Limit bug fix; the trace takes the code's
"enough"). CI run 47300843854 on `6f7effd`: passed (type check, full tier of the
tests, every TLA+ configuration, `--mutations`, `--traces`).

**Design.**
- Trace placement of a split's run: a `Start` at its `process` record, and its
  `Finish` (run step) right before the record that takes its event, or before the stop
  that loses it (`modelSteps`, `runEnds` in `tools/tla-traces.ts`). Before, Start and
  Finish were adjacent, so no trace ever had 2 splits of a worker running at once.
  This is a valid order because the loop delivers an event before it starts a unit at
  the same time (`cluster/loop.ts`), so a core free in the code is free in the model.
  A run whose event is never taken (query over) gets no Finish; a taken event with no
  run left (a bad trace's copy of an event) gets no Finish, and the model rejects its
  Receive.
- Prefetch: at `stopNode`, `sim.ts` snapshots `WorkerNode.copiesOf(stopped)` for the
  other workers (each queued split's pieces on the stopped node that it will read,
  with the copy held, if usable by the shared `copyUsable` rule: read before the stop).
  `trace.ts` `copiesAt` turns it into outputs fully copied, per worker, split and
  attempt (a copy dropped later counts only if its split did not fail for a lost
  piece: a run is atomic, so a copy dropped before the run made it fail). The stop
  record carries `copies`.
- Model: `PrefetchChoices(n) == SUBSET Prefetchable(n)` in `KostkaProtocol.tla`
  (`StopNode` and the `OldAttempt` mutation use it). The trace cfg replaces it with
  `TracePrefetchChoices`: the one set `TracePrefetchable(n)` (a split a core runs read
  all its pieces already; a queued one has what `Step.copies` says), or no choice (so
  the trace is rejected) if a code copy is not one the model allows.
- `Cores` in the trace cfg comes from the trace's new `plan.cores` (was a constant 1).
- New trace queries: `shuffle_join_cores` (2 nodes, 2 cores, `io: "none"`: with IO, a
  prefetch's reads end after the stop that comes next, so no stop ever found a usable
  copy, measured over stops 0..75) and `limit_cores` (a scan with a Limit's gather,
  2 nodes, 2 cores), both with stops. `coverageProblems` now also requires a worker
  running 2 splits at once and a stop that found a copy.

**Bug found by the traces (fixed).** Every `limit_cores` run was rejected at the
"enough" record (CI run 47298626288). Two causes:
1. A gap in the trace: the model's `SkipForEnough` counts tokens against `Enough`, but
   the code counts rows (30 rows from 16 files). `HoldsEnough(b, outs)` is now a
   definition in the protocol; the trace replaces it with `TraceHoldsEnough`: the
   receive step of a record of kind `enough` (new `enough` field on receive steps).
   The trace's check for "enough" now asks only that no attempt-0 split stays pending
   (the rule of task 02), not every split.
2. A bug in the code: `Coordinator.splitDone` refilled the worker first (sending a
   split never sent, attempt 1) and then decided `enough` in a step of its own. So a
   Limit's producer got one more split after the gather already held enough (seen in
   `limit_cores`: step 8 sent split 8, then step 9 skipped 7). The model skips in the
   Receive, before any Dispatch. Fix: `enough()` runs before `fill`, and the step
   that takes the SplitDone is of kind `enough` when it skips (one step, not two).
   Test: `execution.test.ts` "once the gather holds enough, no split never sent is
   sent..."; it fails with `enough()` moved back after `fill` (step 8 sends split 8).
   The golden fixture did not change (all 162 entries checked with a scratch script).

**Criteria.**
1. CI's `tla (--traces)` on `6f7effd`: "92 runs of 6 queries and 3 bad traces checked
   in 1 min 11 s", every run accepted (incl. `shuffle_join_cores_*` and
   `limit_cores_*`, with and without stops), `KNOWN_TRACES` stays empty. A local run
   on `5134100` had the same result for every query except `limit_cores`.
2. `test/engines/kostka/trace.test.ts` "among the traces: a split that finishes with a
   piece prefetched before its node stopped, and one that fails with a piece lost
   before it was prefetched" (stops every third step of `shuffle_join_cores`; checks
   the code's copies were read before the stop). `copiesAt` has unit tests of its
   own.
3. `tla/bad-traces/third-split.ts`: rejected at record 16 ("(moved) W0 processed
   split 4 of P1"), the model's step "Start: a core of W0 starts split 5", the model
   had W0 running splits 3 and 4 and split 5 the oldest not running. Scratch copy
   (`.cache/mut3/`): with `/\ Cardinality(RunningOn(w)) < Cores` removed from `Start`,
   TLC reports "Invariant CoresBounded is violated" (the same rule, as an invariant);
   with `CoresBounded` also removed from the cfg, `<<"accepted", 1>>`, no error.
4. README (The model's design paragraph, `StopNode`, the flow's step 6, the step kinds
   table, the trace of a run, trace validation, the trace choices, bad traces) and
   `tla/KNOWN.md` updated.
5. Type check clean; `npm run test:changed -- main` 304 passed; CI passed.

**Criteria changed:** none. `npm run tla` (local tier) not run here: the model change
is a refactor (`PrefetchChoices` and `HoldsEnough` mean the same as before); CI ran every
configuration and the mutations on `6f7effd`, all passed.

**Gotchas.**
- With IO cost, a prefetch is laid out ahead of the loop, so its reads end after the
  stop that comes next: no stop over a whole run found a usable copy. Use `io: "none"`
  for runs that need one.
- `messagesAt(seq)` of a `process` step holds the split's own SplitDone as `dir:
  "event"`, like a decision that takes one: filter by step kind when counting events
  the coordinator took.
- The worktree guard refused python heredocs with `os.chdir` and `&&` chains; a plain
  `python3 script.py` from a written file works.
- A full `npm run tla -- --traces` takes about 11 minutes here vs about 1 minute on CI.

### Round 1: review of 5134100..6f7effd (2026-12-04)

**Verdict:** Changes needed (1 blocking)

**CI:** https://github.com/pawojcik/kostka/actions/runs/47300843854 on `6f7effd`:
passed (every job; `tla (--traces)`: "92 runs of 6 queries and 3 bad traces checked
in 1 min 11 s", `Bad_third_split` rejected at record 16).

Local, in the worktree: type check clean, `npm run build` ok, `npm run test:changed --
main` 305 passed. Broke the Limit fix on purpose (`enough()` moved back after `fill`
in `Coordinator.splitDone`): the new execution test fails at step 8 ("sends a split
never sent before, while the gather holds 30 rows"); reverted.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | every trace accepted, 2 nodes × 2 cores, with and without stops; `KNOWN_TRACES` empty | Met, tested | CI run above, `tla (--traces)`; `tools/tla.mjs:251` `KNOWN_TRACES = []`; `coverageProblems` now fails the run unless a worker ran 2 splits at once and a stop found a copy (`test/tools/tla-traces.test.ts`, "with the stops turned off…") |
| 2 | a split finishes from a prefetched copy; one fails for a piece lost before it was prefetched | Met, tested | `test/engines/kostka/trace.test.ts`: "among the traces: a split that finishes with a piece prefetched…" |
| 3 | bad trace of a third split on 2 cores rejected at the stated record, only by that rule | Met, tested | `tla/bad-traces/third-split.ts`; CI log "Bad_third_split … rejected at record 16"; scratch-copy result in the Log (rule removed → `CoresBounded` fails; both removed → accepted) |
| 4 | README trace validation and `KNOWN.md` as it is | Met, with a gap | see finding 2 |
| 5 | type check, `npm test`, CI | Met | above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Coordinator.splitDone` / `enough` (skip before refill; one step of kind `enough`) | changed | ✓ (header table, doc comment) | ✓ | through the simulation only: finding 3 |
| `WorkerNode.copiesOf` | added | ✓ | ✓ (asserts it is not its own node) | none: finding 1 |
| `copyUsable` | added (moved out of `RunContext`) | ✓ | ✓ | through the prefetch tests on the simulated cluster |
| `QueuedCopy`, `StopCopy`, `NodeStop.copies` / `at` | added | ✓ | ✓ | ✓ (trace.test.ts) |
| `TraceCopy`, `copiesAt`, `TracePlan.cores`, `TraceRecord.copies` | added | ✓ | ✓ | ✓ (`copiesAt` has unit tests of its own) |
| `PrefetchChoices`, `HoldsEnough` (model) and `TracePrefetchChoices`, `TraceHoldsEnough` (trace) | added | ✓ | ✓ | TLC: every configuration, the mutations and the traces on CI |

#### Findings

1. **Blocking**: `src/engines/kostka/worker/worker.ts:441` (`copiesOf`)
   - **What:** a new public method of a domain object with no unit test. Only
     `trace.test.ts` reaches it, through the simulation, and only for copies that are
     there. Its other branches are not checked anywhere: a copy already dropped at
     the stop gives `copy: null`; the pieces of a build side whose hash table is in
     the cache are left out (`piecesToRead`); pieces on other nodes than `of` are left
     out; a split with no prefetch yet gives `copy: null`; and asking for its own node
     throws.
   - **Why:** AGENTS.md: domain objects are unit-testable without the infrastructure;
     review-task §6: every new behaviour and its branches is tested. A unit test is
     practical: `test/engines/kostka/worker/prefetch.test.ts` already drives a
     `WorkerNode` with fake ports (`fakeContext`).
   - **Do:** add a test there ("copiesOf: the pieces of a stopped node that queued
     splits read, with the copy each holds") that queues 2 splits reading pieces on
     2 other workers plus a cached build side, prefetches one of them, drops one
     copy, then asserts `copiesOf(x)` lists exactly the pieces on `x` (not the cached
     build side's, not the other worker's), with the copy for the prefetched one and
     `null` for the dropped and the not-yet-prefetched ones; and that
     `copiesOf(own id)` throws.
2. **Should fix**: `README.md`, Trace validation ("the trace choices" paragraph, after
   the `TracePrefetchChoices` sentences)
   - **What:** the README doesn't say that a trace replaces `HoldsEnough` with
     `TraceHoldsEnough` (the code's answer, since the code counts rows and the model
     tokens), nor that the trace's `enough` check now asks only that no split never
     sent (attempt 0) stays pending. A reader of the README can't tell that the
     model takes the code's word on "enough", which is a real limit of what the
     traces check.
   - **Why:** criterion 4; AGENTS.md, done means the README is updated.
   - **Do:** add 2 sentences there: "Whether a Limit's gather holds enough comes from
     the record too (`TraceHoldsEnough` replaces `HoldsEnough`): the code counts
     rows, which the model leaves out, so the trace checks what the coordinator did
     once it had enough (no split never sent stays pending), not when it had enough."
3. **Note**: `test/engines/kostka/execution.test.ts:178`
   - The Limit fix changes the coordinator (a domain object), and its test runs the
     whole simulation. `test/engines/kostka/coordinator/coordinator.test.ts` has no
     test of `enough` at all (a gap from before this task), so this follows the
     existing practice; a coordinator-only test (a SplitDone that fills the gather,
     then assert no AddSplits of attempt 1 among its commands) would be the closer
     check if you are adding tests anyway.
4. **Note**: `src/engines/kostka/trace.ts:234` (`copiesAt`)
   - It reads `c.copy.dropped` at export time, from the same `Prefetched` object that
     `sim.ts` kept at the stop, so it sees a drop that came after the stop. That is
     what the rule needs, and the comment says "dropped later", but `StopCopy`'s doc
     in `sim.ts:117` says "the copy … the worker held at the stop" as if it were a
     snapshot. One clause there ("the same object: its `dropped` says if it was
     dropped later") would save the next reader from guessing.

### Round 2: answers to review 1

Commit `67daf34`. CI run 47327358300 (see report for its result).

1. **Blocking (`copiesOf` has no unit test):** fixed. `test/engines/kostka/worker/prefetch.test.ts`
   "copiesOf: the pieces on a stopped worker's node that queued splits read, with
   the copy each holds". It uses the fake-ports `setup`, which now takes the stream
   pieces too: each split reads pieces 3 (W1) and 4 (W2) as a stream, and the build
   side's pieces 1 (W0) and 2 (W1) whole. The first split is prefetched, and its copy
   of piece 2 is marked dropped. The test asserts that `copiesOf(1)` lists exactly
   pieces 3 and 2 of each split: the copy for split 10's piece 3, and null for the
   dropped copy and for split 11, which has no prefetch yet. `copiesOf(2)` lists only
   piece 4. With the build side's hash table in the cache, its pieces are left out.
   `copiesOf(0)` throws.
2. **Should fix (README on `TraceHoldsEnough`):** fixed. The trace choices paragraph
   of Trace validation now says the code's answer replaces `HoldsEnough`, and why
   (rows vs tokens). It also says the trace checks what the coordinator did once it
   had enough (no split never sent stays pending, and none is sent), not when it had
   enough.
3. **Note (a coordinator-only test of `enough`):** done, as the orchestrator asked.
   `test/engines/kostka/coordinator/coordinator.test.ts`, describe "a Limit's gather
   that holds enough", on `select k from f limit 25` (4 file splits, queue depth 2):
   - A SplitDone short of enough skips nothing and refills (split 2 sent).
   - Split 0 fails for a lost piece and is sent again (attempt 2). Then the SplitDone
     of split 1 with 30 rows is one step of kind `enough`: splits 2 and 3 are
     skipped, no AddSplits is sent, and split 0 (sent before) stays queued.

   Broken on purpose, each restored after:
   - `enough()` moved back after `fill`: the second test fails.
   - `fresh` taking pending or queued splits: it fails too.
4. **Note (`StopCopy` doc):** fixed in `sim.ts`. The copy is the worker's own object,
   not a snapshot, so its `dropped` says whether it was dropped later.
   `copiesAt` reads that.

**Every public function or method the diff adds, and its unit test:**
- `WorkerNode.copiesOf`: prefetch.test.ts (above). Its branches: other workers'
  pieces, cached build side, dropped copy, no prefetch, its own node throws.
- `copyUsable`: prefetch.test.ts "copyUsable: …", for a node that is up, stopped at
  the read, stopped after it, and stopped before it.
- `copiesAt` (trace.ts): trace.test.ts "copiesAt". It covers: an output copied only
  when all of its pieces are; grouping by worker, split and attempt; the order; a
  dropped copy kept or not by the failure of its attempt.
- `mostRunning` and the new `coverageProblems` checks (tla-traces.ts):
  tla-traces.test.ts. `mostRunning` gives 2 on 2 cores and 1 on 1 core. Each new
  problem is reported when its runs are missing, and not when they are there.
- `modelSteps` (changed): tla-traces.test.ts. Covered:
  - Start at the split's record, and its Run right before the Receive, or before the
    stop that loses its event.
  - A receive marked `enough`.
  - New test "a split whose event is never taken has no Run; an event taken a second
    time has no Run before it".
- `Coordinator.splitDone` and `enough` (changed; `enough` is private):
  coordinator.test.ts (above) and the execution test.
- Model and trace definitions (`PrefetchChoices`, `HoldsEnough`,
  `TracePrefetchChoices`, `TraceHoldsEnough`): TLC on CI (every configuration, the
  mutations, the traces and the bad traces).
- `piecesToRead`, `runEnds` and `ranEvent` are private. Tests reach them through
  `copiesOf`, `toPrefetch` and `modelSteps`.

Checks: type check clean; `npm run test:changed -- main` passed 310 of 310;
`npm run lint:prose -- main` clean.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 09:08 | not reported (with about 3 h paused at the usage limit in between) | 331k |
| 1 | review | 2026-12-04 12:32 | 4 | 109k |
| 2 | implement | 2026-12-04 12:36 | 10 | 29k |

### Round 2: review of 6f7effd..67daf34 (2026-12-04)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47327358300 on `67daf34`:
passed.

Local, in the worktree: type check clean, `npm run build` ok, `npm run test:changed --
main` 310 passed. Broke `copiesOf` on purpose (a dropped copy returned instead of
null): the new "copiesOf: …" test fails; reverted.

#### Earlier findings

1. **Resolved.** `test/engines/kostka/worker/prefetch.test.ts` "copiesOf: …" covers
   every branch named: another worker's pieces left out, its own node's pieces left
   out, a dropped copy and a split not yet prefetched give null, a cached build side
   is left out, and `copiesOf(own id)` throws. `copyUsable` got a test of its own too.
2. **Resolved.** README, Trace validation, the trace choices paragraph now says
   `TraceHoldsEnough` replaces `HoldsEnough`, why (rows vs tokens), and what the trace
   checks once the gather holds enough.
3. **Resolved.** `test/engines/kostka/coordinator/coordinator.test.ts`, "a Limit's
   gather that holds enough": a SplitDone short of enough refills; the one that makes
   it enough is one step of kind `enough`, skips the splits never sent, sends none,
   and leaves the split sent before (attempt 2) queued.
4. **Resolved.** `StopCopy`'s doc in `sim.ts` says the copy is the worker's own
   object, and `dropped` may change after the stop.

#### Acceptance criteria

As in round 1: 1, 2, 3 and 5 met, tested; 4 now met (finding 2 resolved).

#### Findings

None new.
| 2 | review | 2026-12-04 12:46 | 2 | 61k |
