---
id: 06-trace-validation
status: approved
depends_on: [05-trace-export]
origin: planned
---

# 06: Checking traces against the model

## Goal

`npm run tla -- --traces` runs real queries, exports their traces, and has TLC check
that each is a behaviour of the model; a trace the model does not allow fails at the
record no step matches. `npm run tla` runs it after the configurations. Serves G2
and G4.

## Context

Read the spec's **Trace validation** and **Running it**. Start from
`src/engines/kostka/trace.ts` (task 05), `tla/KostkaProtocol.tla` and `tools/tla.mjs`.
The runner writes each trace as a TLA+ module (`.cache/tla/traces/Trace_N.tla`: the
plan as constants and a sequence of records); `tla/KostkaTrace.tla` defines a
behaviour that takes one model action per record, with the record's choices. Use
TLC's usual approach to trace validation (a variable for the position in the trace,
an action per kind of record that conjoins the model's action with the record's
values, and an invariant or property that the whole trace is consumed, so TLC
reports the last record it reached when it is not).

Traces: the 3 queries of the recovery test in `test/engines/kostka/execution.test.ts`,
with 2 workers per node, each with no stop and with a node stopped every 3 steps; and
the runtime filter query.

From task 05 (its Log has the details):
- A stopped node's second `WorkerGone` is not in the step right after the first: the
  coordinator's decisions on the first come between, and they can assign splits to the
  second worker, which is still up in its view. The model's urgent handling of
  `WorkerGone` must allow steps in between, or the trace won't match.
- In the code a file's rows go to several shuffle partitions, and `makeSplits` drops
  outputs with no rows; the model's `Part[t]` sends each token to one partition.
- Carried over from review 2 of task 05 (should fix): rewrap the bullet at the top of
  `src/engines/kostka/trace.ts` (lines 15-19; line 18 is 99 characters).

## Acceptance criteria

1. Every trace above is accepted, or rejected only as a known bug in `tla/KNOWN.md`
   (named by query and stop). The run prints how many traces it checked and the time.
   Checked by: `npm run tla -- --traces`.
2. The runner checks that it checked what it should: a trace with a stopped node exists
   for each of the 3 queries, and at least one has a split at attempt 2. Checked by:
   the runner fails when they don't, shown by running it with the stops turned off.
3. Two traces the model does not allow are rejected, each naming its record and that
   record's text from the history: the shuffle join's trace edited so that a split is
   dispatched while an output it reads is lost, and one where a `SplitDone` of an old
   attempt is accepted. Checked by: fixtures in `tla/bad-traces/`, run by
   `npm run tla -- --traces`, which passes only when each fails at its stated record.
4. `README.md`'s model section explains trace validation, how to read a failure
   (find the record in the workbench's history and the action the model expected), and
   every property in `KostkaProtocol.tla` is named in it. Checked by: review, and a
   grep of each property's name in `README.md`.
5. The type check and `npm test` pass; `npm run build` succeeds.

## Log

### Round 1: implementation (2026-12-03)

**Commits:** on 77b68aa:

- bde4ea2 (`coordinator-tla-model/06-trace-validation: npm run tla -- --traces checks runs of the code against the model`).
- 7667117 (`... the tla job installs the app's dependencies, which the trace check needs`).

CI on bde4ea2: https://github.com/pawojcik/kostka/actions/runs/47069077021 failed. The tla job had no `npm ci`, so the trace check could not import `hyparquet`.

CI on 7667117 (test and tla jobs, the last commit): https://github.com/pawojcik/kostka/actions/runs/47069364120, passed. On CI, `traces: 60 runs of 4 queries and 2 bad traces checked in 38 s`.

**What changed**

- `tools/tla-traces.ts` (new): the Node side of trace validation, with no Java.
  - `TRACE_QUERIES`: the 3 queries of the recovery test (shuffle_join on 3 nodes, broadcast_limit, count) and the runtime filter query, all with 2 workers per node.
  - `runTraces`: runs each query with no stop, and each query with stops once per stop of node `at % 2` after 0, 3, 6... calls of `step()`. That makes 60 runs.
  - `coverageProblems`: criterion 2.
  - `modelSteps`: turns a trace's records into the model's steps.
    - process → Run; a stop → StopNode with the events lost; plan → Ready with the splits made.
    - Any other decision → a Receive of the event it handled, then a Dispatch per split of each AddSplits, then checks for pipeline_done, enough, done and failed.
    - The owners after a record go on its last step.
  - `traceModule`: writes the .tla (the plan as constants, the steps as `TTraces`) and the .cfg.
  - `byPlan`: groups runs into modules of at most 6.
  - `parseVerdicts`, `parseWhy`, `describeStep`.
- `tla/KostkaTrace.tla` (new): follows trace `tr` one step `l` at a time. Each step is the model's own action, with the code's choices pinned and its effect checked after.
  - `Match` prints `<<"took", tr, l>>` for each step taken; `Accepted` prints when all are taken.
  - The step after the last "took" is where the trace is rejected.
  - To say why, `tools/tla.mjs` checks the trace again up to that step, with the step marked `diagnose`. `Diagnose` prints the model's state there (`Why`).
- `tools/tla.mjs`:
  - `--traces` runs the queries, checks coverage, and writes and checks the modules in `.cache/tla/traces/`.
  - It reports each module's accepted count, and each rejection: the record's index and text, the model's step, and what the model had.
  - It then checks the bad traces in `tla/bad-traces/`, and prints `traces: N runs of 4 queries and M bad traces checked in T`.
  - `npm run tla` with no names runs the traces after the configurations.
  - `KNOWN_TRACES` (empty) is the place for runs rejected because of a code bug.
- `tla/bad-traces/dispatch-lost.ts` and `old-attempt.ts` (new): both edit the shuffle join run with node 0 stopped after 36 calls of `step()`.
- `tla/KostkaProtocol.tla` (the model changes are listed under Departures).
- `src/engines/kostka/trace.ts`: each record has `pipeline` (the step's pipeline or null), needed for a Run step's pipeline. The header bullet carried over from 05 is rewrapped.
- `tsconfig.json`: includes `tla/` (the bad traces are TypeScript).
- `tla/KNOWN.md`: says how a trace rejected for a code bug is recorded (none so far).
- `README.md`:
  - Layout.
  - The urgent-event wording (decisions between one node's WorkerGones).
  - `MidStop` in Dispatch, the cache in Run.
  - "Running it" gains `--traces`.
  - New paragraphs: "Trace validation", the model changes found by traces, "Reading a rejected trace", "Bad traces".
  - The Tests section.

**Acceptance criteria**

1. **All traces accepted.** `npm run tla -- --traces` accepts every trace: 13 modules, 60 runs (shuffle_join 27, broadcast_limit 19, count 13, runtime_filter 1). It prints `traces: 60 runs of 4 queries and 2 bad traces checked in 5 min 47 s`. No run is a known bug, so `KNOWN_TRACES` is empty and KNOWN.md says so.
2. **Coverage.** `coverageProblems` is unit-tested in `test/tools/tla-traces.test.ts` ("with the stops turned off, the runs do not, and it says why"). I also ran it by hand, with the stops turned off (`continue` in `runTraces`, then reverted). Before any TLC, it printed: `traces: they do not show what trace validation is for: no run of shuffle_join has a stopped node; no run of broadcast_limit has a stopped node; no run of count has a stopped node; no split was sent again (attempt 2) in any run. ...`, exit 1.
3. **Bad traces.** Both are rejected at their record, with its text:
   - `Bad_dispatch_lost`: rejected at record 55, `"(moved here) AddSplits 22 (partition 1 (1/4), 300 rows, attempt 2), 23 ... of P2 to W1 ..."`. The model's step: `Dispatch or Move: split 23 (the code's 22), attempt 2, to W1`. The model had: split 23 queued on W1 at attempt 1, `blocked |-> TRUE`.
   - `Bad_old_attempt`: rejected at record 56, `"(a copy, an old attempt) W0 reported split 0 of P0 done ..."`. The model's step: `Receive: SplitDone of split 1 (the code's 0), attempt 1, from W0`. The model had: split 1 queued on W4 at attempt 2, and only `<<"WorkerGone", 3, 0, 0>>` in the inbox.

   The runner fails if a bad trace is accepted or is rejected at another record.
4. **README.** It explains trace validation and how to read a rejection. I checked by grep that it names every property in the cfgs: TypeOK, NoDuplicateResult, ExactlyOnce, QueuesBounded, WholeInputsComplete, WholeReadsWait, ReleasedNotNeeded, OneOwner, ReadsAvailable, EnoughRows, Terminates.
5. **Checks.** Type check: clean. `npm test` (local tier): 382 tests, 382 passed, in 65.9 s. `npm run build`: succeeds. CI passed on the last commit.

`npm run tla`, every configuration after the model changes (times here, all under 5 min). The states are the same as before for all but MCBroadcast and MCTwoPerNode, where `cache` and `MidStop` add some:

| configuration | states | time |
|---|---|---|
| MCScan | 108,362 | 3 min 56 s |
| MCShuffleJoinLive | 22,701 | 3 min 29 s |
| MCTwoPerNode | 77,039 | 3 min 1 s |
| MCShuffleJoin | 60,733 | 2 min 32 s |
| MCBroadcast | 2,042 (1,898 before) | 42 s |
| MCScanErrors | 4,734 | 35 s |
| MCLimit (known bug) | 2,370 | 29 s |
| MCLimitSafety | 6,144 | 27 s |
| MCLimitLive | 518 | 19 s |

`--mutations`: every mutation (9) broke the property it names, here and on CI.

**Departures**

The traces found two things the code does that the model did not allow. The model changed for both: they are right behaviour, not bugs.

- **`MidStop` / `Deciding`.** A stopped node's WorkerGone events reach the coordinator one at a time. After each, the coordinator dispatches and may move partitions, even to a worker of the stopped node that it does not know is gone yet. That worker ignores the split (the model's `SendSplit` doesn't queue on a down worker), and the split goes back to pending with the worker's WorkerGone. Dispatch and Move now need `Deciding` instead of `Idle`. Workers still act only when `Idle`.
- **`cache`.** A worker keeps the hash table of a build side it read whole. A later split of the same partition doesn't read its pieces again, so it doesn't fail when their worker is gone. `Run` reads only the stream refs, plus the whole refs not in the cache. `Complete` drops released buffers from the caches; `StopNode` clears the cache of a gone worker. The mutations' copied actions gained `cache` too.

Other changes for checking traces, with no change to behaviour:

- `Outs(b, i, a, tokens)`, replaced on traces by `TraceOuts`. The partitions come from the code's SplitDone, since in the code a file's rows go to several partitions. So the properties about tokens are checked on MC*.cfg only. The trace cfg checks OneOwner, QueuesBounded, ReleasedNotNeeded and WholeReadsWait.
- `OwnerChoices(todo, up)`, replaced on traces by `TraceOwnerChoices`, the owners the record gives. Without it, a trace with 8 partitions and 4 workers up stalled. It tried 65,536 owner maps at a step and checked the owners only after.
- `Ready(p)` is split into a guard (`Acting /\ CanReady(p)`) and `ReadyWith(p, new)`, so `ReadyStep` can pass the code's splits. `IsSplitChoice(p, new)` checks them without listing every choice.
  - The guard must come before `\E new \in SplitChoices(p)`. In a first version it came after, and MCScan ran 4x slower: SplitChoices, a SUBSET of SUBSET, was computed in every state.
- `ReadsAvailable` leaves out a split sent to a worker that is down (`workerUp`), since that worker never queues it. With `MidStop` the coordinator can send one, and MCTwoPerNode failed on reading such a worker's empty queue. README says so.
- The bad traces and the modelSteps test use the shuffle join with node 0 stopped after 36 calls of `step()`. That is the first stop with a split that fails for a lost piece; at 30 none fails, so `dispatch-lost` finds nothing to move.
- `.github/workflows/deploy.yml`: the tla job runs `npm ci` (the trace check runs the engine).
- Traces of one plan go 6 to a module (SANY ran out of memory on one module of 27).
- `TheTraces == Traces`: a definition with no arguments, computed once.
- The spec said the trace is rejected "at the record no step matches". I first did this in the same run, with `~ENABLED Match`. TLC evaluates ENABLED without its shortcuts, and on a recovery through three pipelines one state took minutes. So the rejection is found from the "took" prints, and the why comes from a second, short TLC run.

**Gotchas**

- TLC evaluates a definition that replaces a constant (`Traces <- TTraces`) every time the constant is read. Wrap it in a definition with no arguments (`TheTraces == Traces`) to compute it once. Before that, a trace took about 1 s a step.
- `TLCEval` inside a RECURSIVE operator's arguments (`Recover`) made liveness checking (`ENABLED` for WF) recompute every level. MCShuffleJoinLive went from 3 min to over 10 min, and it was removed.
  - To find such a stall, send `kill -3 <java pid>` a few times. The stacks show the TLC value classes (`TLCEval`, `LNStateEnabled`). `-coverage` prints nothing while one state takes minutes.
- `pgrep -f "tools/tla.mjs"` matches the watcher loop's own command line, so the loop never ends. Wait with `pgrep -x java`, or for the background notice.
- When TLC prints a long tuple, it wraps it as `<< "why",\n   1,\n ...`. Parse TLC's prints with `\s*` between the parts.
- The worktree guard refuses `sed` with backslash patterns on some paths, `git show ... > file` with other commands in the same call, and python heredocs. Use the Edit tool, and one plain command per call.
- In the shuffle join (3 nodes, 2 workers per node), node 0 has W0 and W3. The test data assumed `w % 2`.

### Round 1: review of bde4ea2..7667117 (2026-12-03)

**Verdict:** Changes needed (1 blocking)

**CI:** https://github.com/pawojcik/kostka/actions/runs/47069364120 on 7667117267d3a91565445b9b217c3019188e32f2: passed (test job; the tla job ran every MC configuration, all 60 traces and both bad traces in 38 s, and `--mutations`: "every mutation (9) broke the property it names").

Local checks in the worktree: the type check is clean, `npm test` passes (382 of 382, 54 s), `npm run test:changed -- main` passes (382 of 382), and `npm run build` succeeds.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | every trace accepted (or a known bug); count and time printed | Met, tested | CI tla job: 13 modules, "N of N traces accepted" for each, then `traces: 60 runs of 4 queries and 2 bad traces checked in 38 s`; `KNOWN_TRACES` is empty, and `tla/KNOWN.md` says so |
| 2 | the runner checks coverage (a stop per query, a split at attempt 2) | Met, tested | `test/tools/tla-traces.test.ts`: "with the stops turned off, the runs do not, and it says why", "runs with a stop and a split sent again show what they are for"; `checkTraces` returns false on any problem before TLC runs |
| 3 | two bad traces rejected at their record, with its text | Not met (one fixture) | `old-attempt` is right. `dispatch-lost` is rejected at its record, but not for the rule it is for: see finding 1 |
| 4 | README explains trace validation, how to read a rejection, names every property | Met, tested | the README has "Trace validation", "Reading a rejected trace" and "Bad traces" paragraphs; a grep finds each of the 11 properties in `README.md` |
| 5 | type check, `npm test`, build | Met, tested | run here, and CI on the last commit |

#### Model changes (the questions asked of this review)

- **`ReadsAvailable` leaves out a split sent to a down worker.** This is faithful
  to the code. In `sim.ts` `stopNode` marks every worker of the node `gone` first.
  Then it hands their `WorkerGone`s to `Coordinator.on` one at a time, and the
  coordinator dispatches after each one. `WorkerNode.handle` returns at once on a
  gone worker, so the `AddSplits` is dropped. `Coordinator.workerGone` then puts
  every split queued on that worker back to pending, the one just sent too. The
  old form failed on MCTwoPerNode because `q[Len(q)]` read an empty queue: it was
  an error in evaluating the property, not a violation it found. The change does
  not weaken the check on any send the old model had. Before, `Dispatch` needed
  `Idle`, and `Idle` with `cluster[w] = "up"` means `workerUp[w]`, because a stopped
  worker's `WorkerGone` stays urgent in the inbox until the coordinator takes it.
  The exclusion only drops checks on the new mid-stop sends to a down worker. Those
  are worth keeping where they make sense: see finding 3.
- **`MidStop` / `Deciding`.** This matches `sim.ts` `stopNode` (see above) and
  `Coordinator.on`. Workers still need `Idle`, which is right: `stopNode` runs every
  `WorkerGone` synchronously, so no worker runs in between. `Receive` keeps
  `IF UrgentPending THEN Urgent(e)`, so between one node's `WorkerGone`s the
  coordinator takes no other event, as in the code. `StopNode` needs `Idle`, so two
  stops never overlap. A node cannot stop twice (`\E w \in gone : workerUp[w]`), so
  the test "a worker of the same node is gone" in `MidStop` is enough.
- **`cache`.** It matches `WorkerNode` (the cache is keyed by join and partition,
  `hash:<id>:p<partition>`; `ReleaseBuffer` drops a buffer's tables; a gone worker
  keeps nothing). `WholePart` is 0 for `per = "all"`, and the keys of a broadcast
  have partition 0, so the cache key in `reads` agrees with `tables`. One case the
  model leaves out: see finding 2.
- **Rejecting at the step after the last "took", not with `ENABLED`.** This is
  sound. `PrintT(<<"took", tr, l>>)` is the last conjunct of `Match`, so TLC prints
  it only for a step that was taken. `parseVerdicts` takes the furthest step over
  every branch. A trace is accepted only if `<<"accepted", tr>>` is printed. Any
  invariant violation or TLC error fails the module (`run.found`). I checked it by
  running `Bad_dispatch_lost` myself: the furthest "took" is 69, so it is rejected at
  step 70, which is record 55, as the runner says.
- **MC configurations, mutations and the time limit.** CI shows every
  configuration with the same states as on main, except MCBroadcast (2,042; it has
  the cache now). All 9 mutations are still caught. Here every configuration is
  under 5 minutes (the Log's table; MCScan is the slowest at 3 min 56 s, with the
  same states as before). Each trace module takes seconds; the whole `--traces` run
  takes 5 min 47 s here, and it is many runs, not one configuration.

#### Domain concepts

No domain concept in `src/` is added. `TraceRecord.pipeline` is added. It is
documented in the header and on the field, and tested in
`test/engines/kostka/trace.test.ts`. The model's new definitions are checked below.

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `TraceRecord.pipeline` (`trace.ts`) | added | ✓ | ✓ | ✓ (`exportTrace` tests) |
| `MidStop`, `Deciding` (`KostkaProtocol.tla`) | added | ✓ (comment names `sim.ts` and `Coordinator.on`) | ✓ | TLC (MC*, traces) |
| `cache` (`KostkaProtocol.tla`) | added | ✓ | misses a table kept by a split that fails: finding 2 | TLC |
| `Outs`, `OwnerChoices`, `IsSplitChoice`, `ReadyWith` | added | ✓ | ✓ | TLC; the trace hooks via `traceModule` test |
| `SentReadsAvailable` | changed | ✓ (comment and README updated) | narrower than it needs to be: finding 3 | mutation `DispatchBlocked` still caught |
| `KostkaTrace.tla` | added | ✓ | ✓ | `test/tools/tla-traces.test.ts` (parse, module, diagnose) and the bad traces |
| `tools/tla-traces.ts` | added | ✓ | ✓ | `test/tools/tla-traces.test.ts` |

#### Findings

1. **Blocking**: `tla/bad-traces/dispatch-lost.ts:33-36`
   - **What:** The bad trace is rejected at its record, but not because the split is
     blocked. It moves the `AddSplits` of split 23 (the code's 22) to right after the
     first `WorkerGone`. At that point the model still has the split **queued on W1
     at attempt 1** (the runner's own "the model had" line). So `MayGet` fails on
     `status = "pending"`, and the refs, which name the places after the remake,
     would not match `Places` either. I checked it. I removed `~Blocked(i)` from
     `MayGet` in a copy of `KostkaProtocol.tla` and ran TLC on
     `.cache/tla/traces/Bad_dispatch_lost`. It is still rejected at step 70 (the
     furthest "took" is 69, the same as with the rule). The fixture's comment and the
     README say it shows that "Dispatch takes only a split that is not blocked". It
     does not show that, and it would pass with that rule gone.
   - **Why:** criterion 3 ("a split is dispatched while an output it reads is
     lost"). The evidence must fail when the behaviour breaks. AGENTS.md, Code and
     tests: "A test must fail when what it checks breaks: remove the rule or the call
     it is for and see it fail."
   - **Do:** Make the edit a dispatch that only the blocked rule refuses:
     - Insert the `AddSplits` at a point where the model has the split **pending**
       and an output it reads is **lost**. That is after the record that put it back
       to pending (its `SplitFailed` lost, or the `WorkerGone` that requeued it), and
       before the record whose `SplitDone` makes that output again. Or pick a split
       that is pending at the `WorkerGone` and reads one of the outputs it lost.
     - Rewrite the moved message's piece places to where the outputs were when they
       were lost: the old holder and attempt, as a buggy coordinator would send them.
       Then `Places` matches, and only `Blocked` refuses the step.
     - Then remove `~Blocked(i)` from `MayGet` (and from `Move`) and check that the
       bad trace is no longer rejected at that record. Revert the change, and write
       the result in the Log.
     - Keep the runner's check that it is rejected at exactly that record.
     - Make the fixture's comment and the README's "Bad traces" paragraph say
       exactly why it is rejected.
2. **Should fix**: `tla/KostkaProtocol.tla:533-538` (Run, the `lost` and `missing`
   branches)
   - **What:** In the code, a worker can keep a hash table from a split that then
     fails. `BufferSource` fetches stream pieces one at a time
     (`buffer-ops.ts:148-173`). The probe builds and caches the table on the first
     batch (`join.ts:103`, `worker.ts:318-329`). If a later stream piece is on a gone
     worker, the split sends `SplitFailed` (lost), and `SplitRun.abort` does not
     drop the cache entry. The model adds `tables` to `cache` only on `SplitDone`.
     So a later split of the same partition on that worker reads the build side
     again in the model but not in the code. The model then misses the code's
     states where that split succeeds although a build piece's worker is gone. A
     trace that goes through such a state would be rejected for no bug.
   - **Why:** The model follows the code, and `cache` is new in this task.
   - **Do:** In the `lost` branch, let the worker keep the tables whose whole pieces
     it found. For example, `\E keep \in {{}, tables} : cache' = [cache EXCEPT ![w]
     = @ \cup keep]`, allowed only when no whole ref in `reads` is on a down worker
     (and none is missing). Or, if the states cost too much, say in Run's comment and
     in the README's `cache` sentence that the model leaves this case out, and why.
3. **Should fix**: `tla/KostkaProtocol.tla:812-826` (`SentReadsAvailable`)
   - **What:** A send to a down worker is now left out of the property entirely.
     The checks on the coordinator's own state still make sense for such a send:
     every output in `s.reads` and `WholeKeys(s)` is available, and each
     whole-read buffer's producer is done. Only the checks on the queued entry
     (`e`) need the worker to be up. As written, a mid-stop dispatch of a blocked
     split to a worker of the stopping node is not checked.
   - **Why:** ReadsAvailable is about what the coordinator sends. Narrowing it more
     than the empty-queue problem needs makes it weaker on the new `MidStop` sends.
   - **Do:** Split the implication. For every pending-to-queued send, check the
     availability and producer-done conjuncts on `splits[i]` and `outputs`. Under
     `workerUp[splits'[i].worker]`, check the queue entry (its split, its refs, and
     the places matching `outputs`). Run MCTwoPerNode and the `DispatchBlocked`
     mutation again.
4. **Note**: `tla/bad-traces/old-attempt.ts` is rejected because the old
   `SplitDone` is not in the model's inbox, not by `Current(e)`. The model can never
   hold an old attempt's event in flight: `StopNode` drops a gone node's events, and
   a lost-failed attempt never sends `SplitDone`. So this is the only way to reject
   it, and the fixture's comment says so ("that event is not on its way any more").
   Fine as it is.
5. **Note**: `MCScan` takes 3 min 56 s here against the 5-minute limit. Its states
   did not change in this task. Keep an eye on it in later model changes.

### Round 2: implementation (2026-12-03)

**Commits:** 9a82ac3 (`coordinator-tla-model/06-trace-validation: dispatch-lost is refused only by the blocked rule; a split that fails with lost may keep its hash tables; ReadsAvailable checks availability on every send`), on 7667117. CI on 9a82ac3 (test and tla jobs): https://github.com/pawojcik/kostka/actions/runs/47076840865, passed. On CI the traces took 45 s, and every mutation (9) broke the property it names.

**Findings of review 1**

1. **Blocking: `dispatch-lost` is rejected for the wrong reason.** Fixed. The fixture no longer moves an existing record. It puts in a new record right before the record that takes the SplitDone (attempt 2 or more) that makes a lost output again. The new record holds one `AddSplits` of a split that, at that point:
   - is pending and reads that output;
   - is sent to the worker the code sent it to next, which owns its partition and has room in its queue for the pipeline;
   - has each piece rewritten to where its output was last made before that point.

   The record's owners are those of the record before it. The fixture finds all of this by replaying the records (splits made, AddSplits, SplitDone, SplitFailed, WorkerGone). Its text says what was put in:

   `(put in) AddSplits 32 (attempt 1) of P2 to W4, while output (split 17) it reads is lost: its pieces where they were before`

   It is rejected at record 64 (step 79). The model had: split 33 `pending`, `blocked |-> TRUE`, W4 up, `queued |-> 0`.

   **Check that only the blocked rule refuses it.** On a copy of the model with `~Blocked(i)` replaced by `TRUE` (in `MayGet` and in `Move`), TLC takes the step: the trace, up to that step, is accepted (`took 1, 79`). With the model as it is, the furthest step taken is 78. The copy was deleted afterwards.

   The fixture's comment and the README's "Bad traces" paragraph now say exactly why each bad trace is rejected. For `old-attempt`, that is because the old event is no longer in the inbox (review note 4).
2. **Should fix: a split that fails with lost keeps its hash tables.** Fixed. In `Run`'s lost branch, the worker may add to its `cache` the tables of the build sides it could read: `\E kept \in {{}, built}`. `built` is the split's tables when every whole piece it reads is on a worker that is up and found; otherwise it is empty. The comment and the README's `Run` bullet say why: the code fetches stream pieces one at a time, and `abort` keeps the tables. The missing branch is unchanged, since a freed piece is itself a bug.
3. **Should fix: `SentReadsAvailable` on a send to a down worker.** Fixed. Every send from pending to queued is checked for:
   - every output in `s.reads \cup WholeKeys(s)` being available;
   - every whole-read buffer's producer being done.

   Only the checks on the queue entry need `workerUp`: its split, its refs and wholes, and the places matching `outputs`. The README's `ReadsAvailable` bullet says so.

**Checks after the changes** (all here, with no TLC and tests at the same time):

- `npm run tla`, every configuration under 5 min:

  | configuration | states | time |
  |---|---|---|
  | MCScan | 108,362 | 3 min 40 s |
  | MCShuffleJoinLive | 22,737 | 3 min 22 s |
  | MCTwoPerNode | 77,231 | 3 min 2 s |
  | MCShuffleJoin | 69,921 | 2 min 44 s |
  | MCBroadcast | 2,042 | 38 s |
  | MCScanErrors | 4,734 | 38 s |
  | MCLimit (known bug) | 2,497 | 28 s |
  | MCLimitSafety | 6,144 | 26 s |
  | MCLimitLive | 518 | 19 s |

  The kept tables add states to MCShuffleJoin (60,733 before), MCShuffleJoinLive (22,701) and MCTwoPerNode (77,039).
- Traces: 60 runs of 4 queries, all accepted, and both bad traces rejected at their records, in 5 min 59 s.
- `--mutations`: every mutation (9) broke the property it names (DispatchBlocked 3,678 states).
- Type check: clean. `npm test`: 382 of 382 passed. `npm run build`: succeeds.

**Gotchas**

- A bad trace must break only the rule it is for. Check it by taking that rule out of a copy of the model and seeing TLC take the step. My first try at the new fixture was refused because the worker's queue was full (`queued |-> 2`), not because the split was blocked.

### Round 2: review of 9a82ac3 (2026-12-03)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47076840865 on 9a82ac3a9990599e064b7dbde02bd1a89ab0ab32: passed.

Local checks in the worktree: the type check is clean, `npm test` passes (382 of 382,
55 s), `npm run test:changed -- main` passes (382 of 382), and `npm run build`
succeeds. `npm run tla -- --traces`, run here on the last commit (no tests at the same
time): 13 modules, every trace accepted, both bad traces rejected at their records,
`traces: 60 runs of 4 queries and 2 bad traces checked in 5 min 55 s`, exit 0.

#### Findings of review 1

1. **Blocking, `dispatch-lost` rejected for the wrong reason:** resolved. I checked it
   myself. I copied `tla/*.tla` and the generated `Bad_dispatch_lost.tla`/`.cfg` to a
   scratch folder, replaced `~Blocked(i)` with `TRUE` in `MayGet` (line 251) and in
   `Move` (line 487), and ran TLC there with `-DTLA-Library` on the copy. TLC took
   step 79 (record 64, the put-in `AddSplits`) and went on to step 108. With the model
   as it is, the runner rejects at step 79 (the furthest "took" is 78), and the model
   had the split `pending`, `blocked |-> TRUE`, W4 up, `queued |-> 0`. So the step
   passes `Places`, the owner check, the queue room and `pending`; only the blocked
   rule refuses it. The fixture's comment and the README's "Bad traces" paragraph say
   so. The runner still checks the exact record.
2. **Should fix, a split that fails with lost keeps its tables:** resolved, and it
   matches the code. `HashProbe` builds the table in `get` on the first pushed batch
   (`join.ts:98-108`), that is, after the first stream piece is fetched, and
   `ctx.cache` stores it in `w.cache` as soon as `buildTable` returns
   (`worker.ts:318-329`). `SplitRun.abort` does not touch `w.cache`. So:
   - a lost first stream piece: no table (`kept = {}`);
   - a lost later stream piece: the table is kept (`kept = built`);
   - a lost or freed build piece: `buildTable` throws before `cache.set`, so no table.
     The model's `built` is `{}` then, since a whole read is down or not found.
   A table already in the cache is not in `reads`, so it is not checked again, as in
   the code (a hit never fetches). The missing branch is left as it was, which is
   fine: a freed piece is a bug state.
3. **Should fix, `SentReadsAvailable` on a send to a down worker:** resolved. The
   availability and producer-done checks now hold for every pending-to-queued send;
   only the queue-entry checks are under `workerUp`. The README's `ReadsAvailable`
   bullet says so. CI's `--mutations` still catches `DispatchBlocked`.
4. **Note** (old-attempt): unchanged, and the README now says why it is rejected.
5. **Note** (MCScan time): 3 min 40 s in round 2's table; still under the limit.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | every trace accepted (or a known bug); count and time printed | Met, tested | `npm run tla -- --traces` here and on CI: 60 runs, all accepted; `KNOWN_TRACES` empty |
| 2 | the runner checks coverage | Met, tested | `test/tools/tla-traces.test.ts` (unchanged since review 1) |
| 3 | two bad traces rejected at their record, with its text | Met, tested | `Bad_dispatch_lost` at record 64, `Bad_old_attempt` at record 56, each with its text; the scratch run above shows `dispatch-lost` fails only by the blocked rule |
| 4 | README explains trace validation and reading a rejection, names every property | Met, tested | README paragraphs; the 11 properties found by grep (review 1), wording updated for findings 1-3 |
| 5 | type check, `npm test`, build | Met, tested | run here, and CI on the last commit |

#### Domain concepts

No domain concept in `src/` changed in this round.

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Run`'s lost branch (`KostkaProtocol.tla`) | changed | ✓ (comment and README) | ✓, matches `join.ts` and `worker.ts` | TLC (MC*, traces) |
| `SentReadsAvailable` | changed | ✓ | ✓ | mutation `DispatchBlocked` still caught |
| `tla/bad-traces/dispatch-lost.ts` | changed | ✓ | ✓ | run by `npm run tla -- --traces` |

#### Findings

6. **Should fix**: `tla/KostkaProtocol.tla:509`
   - **What:** The edited comment above `Run` has one line of 131 characters ("keeps
     them as pieces, ... Only the tokens it reads as a stream go on: a build side").
   - **Why:** LEARNINGS.md, "Edited paragraphs are left wrapped badly".
   - **Do:** Rewrap the whole comment (lines 505-511) to the file's width.
7. **Should fix**: `tla/bad-traces/dispatch-lost.ts:91-92`
   - **What:** `from.messages.find(...)!` has no comment naming what guarantees it.
     (The `records[...]!` index reads at lines 71, 75, 79 and 91 are in range by the
     loop bounds and `again > gone >= 0`, and need no more than that said once.)
   - **Why:** implement-task's TypeScript rules: no `!` without a comment naming what
     guarantees it.
   - **Do:** Add a comment: the message exists because `a` came from
     `sends(records[send])`, which reads that record's `AddSplits` commands. Or drop
     the `!` and fold the `undefined` case into the `continue` on the next line.
8. **Note**: `tla/KostkaProtocol.tla:536` (`built`)
   - The model keeps all of a split's tables or none. In the code, a split with two
     build sides could build the first, then find a piece of the second lost, and
     keep one. No plan in the MC configurations or the traces has a pipeline with
     more than one whole input, so the two agree today. If a query with two joins in
     one pipeline is added, `built` should be per build side.

### Orchestrator: after the merge (2026-12-03)

Review 2's two should-fix findings were fixed in the project's last commit: the
comment above `Run` in `tla/KostkaProtocol.tla` is rewrapped, and
`tla/bad-traces/dispatch-lost.ts` says why its `find(...)!` always succeeds.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-03 05:34 | 167 | 242k |
| 1 | review | 2026-12-03 09:48 | 7 | 124k |
| 2 | implement | 2026-12-03 09:55 | 39 | 45k |
| 2 | review | 2026-12-03 10:35 | 11 | 96k |
