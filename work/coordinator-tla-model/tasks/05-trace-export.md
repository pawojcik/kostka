---
id: 05-trace-export
status: approved
depends_on: [03-limit-and-filters]
origin: planned
---

# 05: Exporting the trace of a run

## Goal

`exportTrace(execution)` in `src/engines/kostka/trace.ts` returns the trace of a
kostka run, in the model's terms: the plan's shape, the file tokens, and one record
per step of the history with the commands and events as values. Serves G2.

## Context

Read the spec's **Trace validation** and **Compatibility**. Start from
`src/engines/kostka/sim.ts` (`log`, `drain`, `decided`, `stopNode`, the history),
`src/cluster/loop.ts` (`LoggedMessage`, `Step`, `History`),
`src/engines/kostka/protocol.ts`, and `coordinator/state.ts` (split and owner
histories by `seq`). Match the constants and record fields to `tla/KostkaProtocol.tla`
as task 03 left it: the next task reads this trace in TLA+.

`sim.ts` keeps each step's commands and events (lost events included) as values, by
reference, beside the text it keeps now. `trace.ts` is a pure function over the
execution: the coordinator and the workers do not change.

Carried over from the review of task 04 (should fix and a note): in `README.md`'s
paragraph "A mutation is two files", say that when a step of `KostkaProtocol.tla`
changes, the mutations' copies of that step (`Dispatch`, `HandleGone`, `AcceptDone`,
`StopNode`, `Receive`, `SkipForEnough`) change the same way, or a copy drifts and still
passes `--mutations`. In the header of `tla/mutations/OldAttempt.tla`, say that the code
checks only `Current` (`coordinator.ts`, `splitDone`), and that the model's extra
"worker up" check drops the same late events, so both guards are removed.

## Acceptance criteria

1. For the shuffle join of the recovery test (`select name, sum(v), count(*) from f
   join d on f.k = d.k group by name`, joinStrategy shuffle, shufflePartitions 4),
   run with 2 workers per node on 2 nodes and node 1 stopped after 40 calls of
   `step()`, `exportTrace` returns one record per step of the history in order, with
   the plan's pipelines, buffers, workers and their nodes; every `AddSplits`,
   `ReleaseBuffer`, `SplitDone`, `SplitFailed` and `WorkerGone` of the history as a
   value (no rows, metrics or piece sizes); the lost events; and the splits made at
   each `plan` step with what each reads. Checked by:
   `test/engines/kostka/trace.test.ts`, which compares the records' messages with the
   history's messages one to one and asserts every kind above appears.
2. Worker and node ids are kept apart: in the test above, a record names worker 3 on
   node 1. Checked by: the same test.
3. A query with a runtime filter that skips files has fewer file tokens than the
   scanned table has files, and the skipped files are named. Checked by: the same test
   file, on the runtime filter query of `test/engines/kostka/execution.test.ts`.
4. `exportTrace` returns plain data: `JSON.stringify` of it, parsed back, is deep
   equal to it. Checked by: the same test file.
5. The golden fixture test and the recovery tests pass unchanged. Checked by:
   `npm test`.
6. The type check and `npm test` pass; `npm run build` succeeds.

## Log

### Round 1: implementation (2026-12-03)

**Commits:** ebf6e5e (`coordinator-tla-model/05-trace-export: exportTrace returns a kostka run in the model's terms; sim.ts keeps each step's messages as values`), on 28d79c6. CI on ebf6e5e (test and tla jobs): https://github.com/pawojcik/kostka/actions/runs/47034150496, passed.

**What changed**

- `src/engines/kostka/sim.ts`: beside each step's `LoggedMessage`s it keeps the values (`SentMessage`: `dir` and the `Message` itself, by reference), lost events included, in `sent[seq]`, read with `messagesAt(seq)`. It records `stops` (`{ node, before }`: the node stopped before which step). An event the coordinator takes and decides nothing for is kept as `dir: "ignored"` on the last step's values (no step shows it); an ignored event carrying lost events is an assertion failure (the first WorkerGone of a stop is always handled). `record()` asserts that the values and the history have the same number of steps. `nodeOf(w)` is public (trace.ts needs each worker's node). No behaviour change: the golden test and recovery tests pass unchanged.
- `src/engines/kostka/trace.ts` (new): `exportTrace(execution)`, a pure function returning `{ plan, files, records }`; `traceMessage(m)` turns a protocol message into its value without rows, metrics, filter keys or piece sizes (a SplitDone keeps its pieces' ids/buffer/partition/worker/split, the partitions it wrote, filter ids, and `result: boolean`). The plan: workers with nodes, pipelines (dependsOn, source files {tokens, files, skipped, filtered} or buffer {buffer, whole, always}, wholeInputs {buffer, per}, sink or null), buffers (mode, n, partitioning, producer, consumers, enough), queueDepth. File tokens are named by the split that read the file: `f<split id>`. Each record: seq, kind, text, node, worker (of a process step), stopped, messages (one to one with the step's log), ignored, made (splits made at the step, with what each reads), owners (after the step). It checks, as it builds each record, that each value's dir and type match the logged line.
- `README.md`: a paragraph "The trace of a run" in the model's section; `trace.ts` in Layout; the carried-over sentence on mutations' copied steps (`Dispatch`, `HandleGone`, `AcceptDone`, `StopNode`, `Receive`, `SkipForEnough`).
- `tla/mutations/OldAttempt.tla`: header says why both guards go (carried over from review 04; see the departure below).

**Acceptance criteria**

1. `test/engines/kostka/trace.test.ts`, "one record per step of the history, in order, with its messages one to one" (every logged message compared: dir, type, `describeMessage` of the kept value equal to the logged text, and the record's message equal to `traceMessage` of it), "every kind of command and event appears, with lost events, and the stop" (AddSplits, ReleaseBuffer, SplitDone, SplitFailed with a lost piece, WorkerGone, a lost event, the stop record), "messages are values with no rows, metrics, filter keys or piece sizes", "the plan's shape", "the splits made at each plan step, with what each reads", "partition owners after each step". **Changed** (see below): node 1 is stopped after 40 calls of `step()`, not 10.
2. Same file, "worker and node ids are kept apart: a record names worker 3 on node 1" (and W2 on node 0); "the plan's shape" asserts workers 0..3 on nodes 0, 1, 0, 1.
3. Same file, "exportTrace: a runtime filter that skips files": the query of execution.test.ts; f has 16 files, fewer tokens, `skipped` has the rest by path, and skipped plus token paths equal the scan's files.
4. Same file, "plain data: JSON.stringify, parsed back, is deep equal to it" (and again on the runtime filter trace).
5. `npm test`: 365 passed (355 before, plus the 10 new); `test/api/golden.test.ts` and the recovery tests unchanged and passing.
6. Type check clean, `npm test` passes, `npm run build` succeeds; CI passed.

**Changes to the criteria**

- Criterion 1: old "node 1 stopped after 10 steps", new "node 1 stopped after 40 calls of `step()`". Why: with a stop after 10 calls, the run has no SplitFailed (no split has read a piece of node 1 yet), so "asserts every kind above appears" could not hold. Measured over stops after 1 to 75 calls: the first with a SplitFailed is 36 (but no lost event there); 40 has 4 SplitFailed (lost) and 2 lost events. The orchestrator should apply this wording to the task file (an agent in a worktree can't edit it). Note: one `step()` may record several steps of the history; at 40 calls the stop comes before history step 56.

**Departures**

- The review of 04 asked the OldAttempt header to say "the code checks only `Current`". It does not: `Coordinator.on` (coordinator.ts, `if (!this.state.cluster.workers[e.worker]!.up) return;`) drops an event from a gone worker, and `splitDone` checks the attempt. The header says the code has both guards, each alone drops a stopped node's late event, so both are removed.
- Records have `ignored` events (spec: "nothing dropped"). In today's code none occur: a stopped node's events are lost with it, no split is re-sent while its event is in flight, and no event is delivered after the query is done or failed. The test asserts the run has none; the path is only guarded by the assertion in sim.ts.
- A WorkerGone of a stopped node's second worker is not in the step right after the first: the coordinator's dispatch decisions on the first WorkerGone come between (it may even assign splits to the second worker, still up in its view). The model's urgent WorkerGone handling should allow this; the next task (trace validation) needs to know it.

**Gotchas**

- "After N steps" in the recovery tests counts `step()` calls, and one call may record several steps of the history; use `e.events.length` for a history index.
- The worktree guard refuses `git add -A` and `cmd && git ...` chains; run each git command alone.
- For task 06: in the code a file split's rows go to several partitions of a shuffle, and `makeSplits` drops outputs with no rows; the model's `Part[t]` sends a token to one partition. The trace gives `SplitDone.partitions` (from the pieces) so the next task can see this.

### Round 1: review of 28d79c6..ebf6e5e (2026-12-03)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47034150496 on ebf6e5e54aa453f399d5f515e085b290aea3490d: passed

Checks run in the worktree: the type check is clean; `npm test` 365 passed; `npm run
build` succeeds; `npm run test:changed -- main` 259 passed. The golden fixture and the
recovery tests are not changed by the diff.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | shuffle join, node 1 stopped after 40 `step()` calls: one record per step, plan shape, every kind as a value, lost events, splits made | Met, tested | `test/engines/kostka/trace.test.ts`: "one record per step of the history, in order, with its messages one to one" (counts every logged message compared), "every kind of command and event appears, with lost events, and the stop", "messages are values with no rows, metrics, filter keys or piece sizes", "the plan's shape…", "the splits made at each plan step, with what each reads" |
| 2 | worker and node ids apart: worker 3 on node 1 | Met, tested | same file: "worker and node ids are kept apart…"; "the plan's shape" asserts W0..W3 on nodes 0, 1, 0, 1 |
| 3 | runtime filter: fewer file tokens than files, skipped files named | Met, tested | same file: "exportTrace: a runtime filter that skips files" |
| 4 | plain data, survives JSON | Met, tested | same file: "plain data: JSON.stringify, parsed back, is deep equal to it" (and in the runtime filter test) |
| 5 | golden and recovery tests pass unchanged | Met, tested | `npm test`; no fixture or recovery test in the diff |
| 6 | type check, `npm test`, build | Met, tested | run here, and CI above |

**Changed criterion 1** (10 steps → 40 calls of `step()`): the reason holds. With a
stop after 10 calls no split has read a piece of node 1, so no `SplitFailed` exists and
"every kind appears" could not be asserted. The new wording still shows the goal (a run
with a stopped node, every kind of message, lost events), and saying "calls of
`step()`" instead of "steps" is more exact, since one call can record several steps.

**The departure on `OldAttempt.tla`'s header:** the implementor is right and the task
04 review was wrong. `src/engines/kostka/coordinator/coordinator.ts:137` (unchanged,
same on `main`) returns early for a `SplitDone` or `SplitFailed` from a worker that is
not up, before `splitDone` checks the attempt (line 453). So the code has two guards,
as the model's `Receive` has (`cluster[e.worker] = "up"` and `Current(e)`), and the new
header says so correctly.

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `exportTrace`, `Trace` and its record types (`src/engines/kostka/trace.ts`) | added | ✓ (header) | ✓ typed, readonly; asserts the values match the logged lines | ✓ `trace.test.ts` |
| `traceMessage` | added | ✓ | ✓ exhaustive switch | ✓ "traceMessage: keeps what the model needs…" |
| `SentMessage`, `NodeStop`, `messagesAt`, `stops`, public `nodeOf` (`sim.ts`) | added | ✓ | ✓ `record()` asserts one set of values per step | through `trace.test.ts` (infrastructure, not domain) |

The coordinator and the workers are not touched: trace export lives in the
infrastructure (`sim.ts`) and a pure function beside it, as the onion asks. No clock or
randomness is read. A fact that crosses the boundary is checked on both sides: `sim.ts`
asserts the values and the history have the same number of steps when it writes them,
and `exportTrace` asserts each value's count, `dir` and `type` match the logged line
when it reads them. The tests would fail if the behaviour broke: they compare every
logged message one to one (and count that all were compared), and assert each kind,
the lost event and the stop record by name.

#### Findings

1. **Should fix**: `src/engines/kostka/sim.ts:259-272` (`ignored()`), and the
   `ignored` field of `TraceRecord` (`src/engines/kostka/trace.ts`)
   - **What:** the path that keeps an event the coordinator took and decided nothing
     for is never reached. I made `ignored()` throw instead of recording, and ran
     `execution.test.ts` (every stop of the recovery tests, full tier), `trace.test.ts`,
     `test/ui/session.test.ts` and `test/execution/metrics.test.ts` with
     `KOSTKA_TESTS=full`: 55 passed, the probe never fired. So the branch and the
     `ignored` field are untested, and task 06 would have to model a case that never
     occurs.
   - **Why:** "No abstraction until a second use needs it", and "Assert what must
     hold": the spec says nothing is dropped, and in today's code nothing is.
   - **Do:** replace the recording with an assertion: in `ignored()`, if the
     coordinator took an event and decided no step, throw `internal("the coordinator
     took <event> and decided nothing: the trace would drop it")`. Remove `"ignored"`
     from `SentMessage["dir"]` and the `ignored` field from `TraceRecord`, and the test
     line that asserts it is empty. If a later change makes ignored events real, it adds
     them back with a test that reaches them.
2. **Should fix**: `README.md:1163-1165` ("The trace of a run")
   - **What:** it says `sim.ts` keeps "the events the coordinator took and ignored (an
     old attempt's, a gone worker's; no step shows them)". A learner reads that these
     happen; in this code they never do (finding 1).
   - **Why:** the README must match the code (`AGENTS.md`, Done means).
   - **Do:** with finding 1, say instead that every event the coordinator takes makes a
     step, and `sim.ts` asserts it.
3. **Note**: `README.md:1149-1150`: "drops the coordinator's check" is singular, while
   the header of `OldAttempt.tla` now (rightly) says the code and the model have two
   guards. Say "drops the coordinator's two checks (the worker is up, the event is from
   the current attempt)".
4. **Note**: `src/engines/kostka/trace.ts` (`exportTrace`, `new Map(e.stops…)`): two
   stops before the same step would overwrite each other silently. It cannot happen
   today (each stop records a `worker_gone` step first), but an assertion that the
   `before` values are distinct would make it explicit.
5. **Note** for task 06: the second `WorkerGone` of a stopped node comes after the
   coordinator's decisions on the first (the test asserts this), so the model's urgent
   handling of `WorkerGone` must allow steps in between, as the implementor says.

### Round 2: answers to review 1

**Commit:** dbb0b1a. CI on it (test and tla jobs): https://github.com/pawojcik/kostka/actions/runs/47035570298, passed. `npm run test:changed` 259/259 and `npm test` 365/365 pass, and the type check is clean.

1. Fixed. `sim.ts`: `ignored()` is now `handled()`. It asserts that the coordinator made a step of every event it took; if it made none, it throws `internal(...)`, which names the event and says that the history and the trace would miss it. `SentMessage.dir` is now `LoggedMessage["dir"]`, with no `"ignored"`. `TraceRecord.ignored` is gone, along with its filtering in `exportTrace` and the test's assertion on it. The header comments of `sim.ts` and `trace.ts` changed to match.
2. Fixed. README, "The trace of a run": `sim.ts` keeps each step's messages as values and asserts that every event the coordinator takes makes a step, so no event is missing from a trace.
3. Fixed. README, `OldAttempt` paragraph: the mutation drops the coordinator's two checks (the worker is up, and the event is from the current attempt), since either one alone drops a late event. I rewrapped the paragraph.
4. Fixed. `exportTrace` builds the map of stops in a loop and throws `internal(...)` when two nodes stopped before the same step.

### Round 2: review of ebf6e5e..dbb0b1a (2026-12-03)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47035570298 on dbb0b1ad1c7469c81bb54897595eea4360344f0a: passed

Checks run in the worktree: the type check is clean; `npm test` 365 passed; `npm run
build` succeeds; `npm run test:changed -- main` 259 passed.

#### Earlier findings

1. **Resolved.** `sim.ts` `handled()` (lines 256-265) throws `internal(...)` when the
   coordinator took an event and logged no step of it. This is right: the first
   decision of a handled event logs it and sets `handling` to null (lines 284-287), so
   a `handling` still set after `coordinator.on` means no step was made. The old check
   on lost events (`h.extra.length`) is covered by the new one, since it throws in
   every case where the event was not logged. `"ignored"` is gone from
   `SentMessage["dir"]`, `TraceRecord.ignored` and its filter are gone from
   `trace.ts`, and the test line is gone. `grep ignored` finds no trace of it left in
   `sim.ts`, `trace.ts`, the test or the README's trace paragraph.
2. **Resolved.** `README.md` "The trace of a run" now says `sim.ts` asserts that every
   event the coordinator takes makes a step. The paragraph is wrapped to the file's
   width.
3. **Resolved.** `README.md`, the `OldAttempt` paragraph names the two checks (the
   worker is up, the event is from the current attempt). Rewrapped correctly.
4. **Resolved.** `exportTrace` builds the stops map in a loop and throws `internal(...)`
   naming both nodes when two stops come before the same step. The message says what
   broke.
5. Note for task 06: unchanged, nothing to do here.

The two new assertions guard paths that today's code never reaches (review 1 probed
this over the full tier); per `AGENTS.md`, a failed assertion is a bug, so no test
reaches them, which is right.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | shuffle join, node 1 stopped after 40 `step()` calls: one record per step, plan shape, every kind as a value, lost events, splits made | Met, tested | `test/engines/kostka/trace.test.ts` (unchanged but for the removed `ignored` line) |
| 2 | worker and node ids apart: worker 3 on node 1 | Met, tested | same file: "worker and node ids are kept apart…" |
| 3 | runtime filter: fewer file tokens than files, skipped files named | Met, tested | same file: "exportTrace: a runtime filter that skips files" |
| 4 | plain data, survives JSON | Met, tested | same file: "plain data: JSON.stringify, parsed back, is deep equal to it" |
| 5 | golden and recovery tests pass unchanged | Met, tested | `npm test`; neither is in the diff |
| 6 | type check, `npm test`, build | Met, tested | run here, and CI above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `SentMessage` (`sim.ts`) | changed: no `"ignored"` | ✓ | ✓ | through `trace.test.ts` |
| `TraceRecord` (`trace.ts`) | changed: no `ignored` | ✓ header updated | ✓ | ✓ |

#### Findings

6. **Should fix**: `src/engines/kostka/trace.ts:18`
   - **What:** the header line "the node that stopped just before the step; the splits
     made at the step, with what each reads;" is 99 characters; the rest of the
     header wraps at about 87.
   - **Why:** `LEARNINGS.md`, "Edited paragraphs are left wrapped badly": rewrap the
     whole paragraph after an edit.
   - **Do:** rewrap that bullet (lines 15-19) to the header's width, for example end
     line 18 after "the splits made at" and carry "the step, with what each reads; and
     the partition owners right after it." onto line 19.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-03 05:06 | 13 | 184k |
| 1 | review | 2026-12-03 05:20 | 5 | 80k |
| 2 | implement | 2026-12-03 05:26 | 5 | 6k |
| 2 | review | 2026-12-03 05:31 | 3 | 58k |
