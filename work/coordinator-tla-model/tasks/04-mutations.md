---
id: 04-mutations
status: approved
depends_on: [03-limit-and-filters]
origin: planned
---

# 04: Each property catches the bug it is for

## Goal

For each safety property and `Terminates`, a copy of the model with one rule broken
makes TLC report that property, and `npm run tla -- --mutations` checks all of them.
Serves G1.

## Context

Read the spec's exit criterion 2. Start from `tla/KostkaProtocol.tla` and
`tools/tla.mjs`. A mutation is a small change to one action; keep each as a module in
`tla/mutations/` that differs from the model only in that action (for example by
`INSTANCE` of the model with one definition overridden, or a copy with a header
comment saying what is broken and which lines differ), so a reader sees the
difference at once.

## Acceptance criteria

1. `tla/mutations/` has one broken model per rule, each with a configuration and the
   property it must break: accept a `SplitDone` from an old attempt
   (`NoDuplicateResult` or `ReadsAvailable`); dispatch a blocked split
   (`ReadsAvailable`); release a buffer while a reader runs (`ReleasedNotNeeded`); skip
   `Recover` (`Terminates`); let a worker queue `QueueDepth + 1` (`QueuesBounded`);
   never move a gone worker's partitions (`OneOwner`); and one for each other property
   in the spec's **Properties** (`ExactlyOnce`, `EnoughRows`, `WholeInputsComplete`).
   Checked by: the folder, reviewed against the list.
2. `npm run tla -- --mutations` passes only when every mutation fails with its
   expected property; it fails, naming the mutation, if one passes or breaks another
   property. Checked by: running it, and running it with one mutation's broken rule
   made correct again.
3. `README.md`'s model section says what the mutations are for and how to add one.
   Checked by: review.
4. The type check and `npm test` pass; `npm run build` succeeds.

## Log

### Round 1: implementation (2026-12-03)

**Commits:** 7f0bc41 (on 802802e). CI: https://github.com/pawojcik/kostka/actions/runs/47030312123 passed (the `tla` job runs both steps; the Mutations step took 33 s on CI, every mutation caught).

**Design.** A mutation is `tla/mutations/<Name>.tla` + `<Name>.cfg`. The module
`EXTENDS` an instance (`MCScan`, `MCLimitLive`, `MCShuffleJoin`) and defines the
broken step under a new name, a copy of the model's with the changed line marked
`\* was: ...`; the cfg is the instance's cfg plus one definition override
(`Dispatch <- QueueTooDeepDispatch`: TLC lets a cfg replace any definition) and a
line `\* Expect: <property>`. No copy of `KostkaProtocol.tla` is kept, so the
difference is in one place. `tools/tla.mjs`: `check` was split into `runTLC(rel)`
(runs TLC from `tla/` on `MCScan` or `mutations/OldAttempt`, so the module finds
what it extends) and the verdict; `--mutations [names]` runs every mutation (not
stopping at the first failure), passes only when each reports exactly its
expected property, and ends naming every one that did not. CI's `tla` job has a
second step, `npm run tla -- --mutations`.

**Mutations** (all from `npm run tla -- --mutations`, 6 min 43 s in all on the Pi):

| Mutation | Rule broken | Instance | Caught by | States, time |
|---|---|---|---|---|
| OldAttempt | Receive takes any SplitDone (+ StopNode keeps late events) | MCScan, QueueDepth 3 | NoDuplicateResult | 75,865, 2 min 48 s |
| DispatchBlocked | `Blocked == FALSE` | MCScan | ReadsAvailable | 3,689, 31 s |
| ReleaseEarly | ToRelease without "every reader done" | MCScan | ReleasedNotNeeded | 1,529, 26 s |
| NoRecover | Recover changes nothing | MCScan, no ReleasedNotNeeded, no deadlock check | Terminates | 15,548, 55 s |
| QueueTooDeep | Dispatch `< QueueDepth + 1` | MCScan | QueuesBounded | 68, 7 s |
| OwnersStay | HandleGone leaves owners | MCScan | OneOwner | 2,585, 31 s |
| DoneTooSoon | AcceptDone completes with a split still queued | MCScan | ExactlyOnce | 2,411, 28 s |
| EnoughTooSoon | SkipForEnough `held + 1 >= enough` | MCLimitLive (no stop, so KNOWN.md's bug can't hide it) | EnoughRows | 292, 19 s |
| WholeOtherPartition | WholeKeys gives every partition's outputs | MCShuffleJoin (partition 1 has no build file) | WholeInputsComplete | 4,899, 34 s |

**Criteria.**
1. The folder holds the 9 above, one per rule in the list plus ExactlyOnce,
   EnoughRows and WholeInputsComplete; each header says the rule, the property and
   the lines that differ.
2. `npm run tla -- --mutations`: "every mutation (9) broke the property it names",
   exit 0. With QueueTooDeep's line made correct again (`< QueueDepth`): "QueueTooDeep:
   108,362 distinct states, 4 min 18 s: every property holds, and QueuesBounded should
   be violated: the broken rule is not caught ..." and "1 of 2 mutations did not break
   the property they name: QueueTooDeep", exit 1. Another property breaking first is
   reported too: OldAttempt with QueueDepth 2 printed "QueuesBounded is violated, and
   NoDuplicateResult should be", with the counterexample. Unknown names and options are
   refused with the list of mutations.
3. README's "The model" section has a **Mutations** paragraph: what they are for, the
   table, how one is made and added, why OldAttempt changes two steps, and the time;
   the layout and Tests sections mention them.
4. Type check passes; `npm test` 355/355 (46 s); `npm run build` succeeds. `npm run
   tla -- MCLimit` still reports its known bug after the refactor of `check`; CI runs
   the whole `npm run tla`.

**Departures.**
- OldAttempt changes two definitions, not one. In the model, as in `sim.ts`, a
  stopped node's events are lost with it, and no other step sends a split again while
  its event is on its way, so no old-attempt event ever reaches the coordinator:
  breaking only Receive's check can't be caught by anything. The mutation also
  makes StopNode keep the events in flight (as a real network may). Control: with
  only the StopNode change (Receive correct), every safety property holds on MCScan
  with QueueDepth 3 (244,100 states, 3 min 53 s, run once from a scratch cfg, not
  kept). With Terminates too it was over 200k states and still checking liveness
  after 5 minutes, so I stopped it.
- OldAttempt's cfg uses QueueDepth 3: with 2, a taken old SplitDone makes the
  coordinator forget a split is still queued on another worker, it sends one more,
  and QueuesBounded breaks first (a shorter path to the same bug).
- NoRecover leaves out ReleasedNotNeeded (a lost, needed output whose split is done
  breaks it at once) and the deadlock check (TLC would report Deadlock before
  liveness). Both are said in the cfg and the module header.
- TypeOK and WholeReadsWait have no mutation: the criteria list neither.

**Gotchas.**
- TLC's cfg can override any definition (`Op <- MutOp`, same arity), also of an
  extended module, so a mutation needs no copy of the model. TLC finds the
  extended modules when it runs from `tla/` with `mutations/X.tla` as the spec.
- This Pi has 906 MB of RAM: run one TLC at a time, never TLC and `npm test` together.
- With `-workers auto`, the state count at which a mutation's violation is found
  varies from run to run (DispatchBlocked 3,358 / 3,960 / 3,689); the property did
  not.
- MCScan, checked whole with Terminates, takes 4 min 18 s here (108k states).

### Round 1: review of 802802e..7f0bc41 (2026-12-03)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47030312123 on 7f0bc413469add98a6fc3ca9c8798b806cf65a62: passed (the `tla` job's Mutations step ran, and all 9 were caught)

**Checks run here:** the type check passes; `npm test` 355/355 (44 s); `npm run build`
succeeds; `npm run test:changed -- main` reaches no test file, which is right, since
nothing in `src/` changed. `npm run tla -- --mutations`, run alone: "every mutation (9)
broke the property it names", exit 0, 6 min in all (OldAttempt 2 min 2 s).

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | one broken model per rule in `tla/mutations/`, each with its cfg and property | Met, tested | I checked the folder against the list: OldAttempt (NoDuplicateResult), DispatchBlocked (ReadsAvailable), ReleaseEarly (ReleasedNotNeeded), NoRecover (Terminates), QueueTooDeep (QueuesBounded), OwnersStay (OneOwner), plus DoneTooSoon (ExactlyOnce), EnoughTooSoon (EnoughRows), WholeOtherPartition (WholeInputsComplete). Each `.tla` extends an instance and changes one marked line (`\* was:`); each `.cfg` swaps one definition and names `\* Expect:`. OldAttempt changes two definitions: see the note below. |
| 2 | `--mutations` passes only when each fails with its own property; fails naming the mutation otherwise | Met, tested | My run: all 9 caught, exit 0. Negative checks, both reverted after: (a) EnoughTooSoon made correct (`held >= …`): "EnoughTooSoon: … every property holds, and EnoughRows should be violated: the broken rule is not caught"; (b) QueueTooDeep's `Expect` changed to OneOwner: "QueuesBounded is violated, and OneOwner should be". Both runs ended "2 of 2 mutations did not break the property they name: EnoughTooSoon, QueueTooDeep", exit 1. CI runs the step on every push. |
| 3 | README says what mutations are for and how to add one | Met, not tested | Read "The model" → **Mutations**: why, the table, the two files, how to add one, why OldAttempt changes two steps; the layout and Tests sections mention it. A review is the stated check. |
| 4 | type check, `npm test`, build | Met, tested | ran here, see above |

**On the questions I was asked to judge:**

- **OldAttempt is a fair stand-in.** In the code (`coordinator.ts:453`,
  `splitDone`) the only guard is "queued, on this worker, this attempt" (the model's
  `Current`). In `sim.ts:292` a stopped node's events that were not delivered are lost
  with it, and nothing else sends a split again while its event is on its way. So in
  the model, as in the simulation, an old attempt's event never arrives, and breaking
  only the guard can't be caught. A real transport can deliver a message from a node
  after the coordinator has declared it gone (a slow link, a missed heartbeat), so
  keeping those events in flight is a behaviour the coordinator must handle. That is
  why the code has the guard at all. The model's Receive has two guards
  (`cluster[e.worker] = "up"` and `Current(e)`); the code has only the second. The
  mutation drops both, which matches a coordinator with no guard.
- **The control run is enough.** I ran it again myself: StopNode changed, Receive
  correct, every safety property of the mutation's cfg on MCScan with QueueDepth 3:
  "Model checking completed. No error has been found", 244,100 distinct states, 3 min
  48 s (the same count the implementor reports). So the NoDuplicateResult violation
  comes from the Receive change. Leaving out `Terminates` in the control is fine: the
  mutation is expected to break a safety property.
- **NoRecover still shows that Terminates catches a missing Recover.** The base
  MCScan passes Terminates, and the only change is Recover, so a Terminates violation
  can only come from it. Turning off the deadlock check only makes TLC report the
  stuck query as a liveness failure (a state that stutters forever) and not as
  "Deadlock", which TLC would report first. Leaving out ReleasedNotNeeded is right:
  it catches the same bug earlier, as a safety property, and the cfg and header say
  so. My run: "NoRecover: 15,548 distinct states: Terminates is violated, as
  expected".

#### Domain concepts

No domain concept is added or changed: nothing in `src/` changed. The change is to the
model's tooling (`tools/tla.mjs`: `runTLC`, `expected`, `checkMutation`, the
`--mutations` option), the mutation modules, the workflow and the README.

#### Findings

1. **Should fix**: `README.md:1129` (the paragraph "A mutation is two files…")
   - **What:** each mutation copies a whole step of the model (Dispatch, HandleGone,
     AcceptDone, StopNode, Receive, SkipForEnough). When a later change edits that step
     in `KostkaProtocol.tla`, the copy keeps the old step. It would still break its
     property, so `--mutations` stays green, but it would no longer differ from the
     model "only in the marked line".
   - **Why:** G4 (the model kept up to date), and the task's context: "so a reader
     sees the difference at once".
   - **Do:** add one sentence to that README paragraph: "When you change a step of
     the model that a mutation copies, change the copy the same way, so that it still
     differs only in its marked line." You could also say it in each copying
     mutation's header (for example "a copy of AcceptDone in KostkaProtocol.tla").
2. **Note**: `tla/mutations/OldAttempt.tla:4-6`
   - **What:** the header says Receive drops both guards, but not that the code has
     only `Current`, and that neither guard alone is caught (each covers the other for
     a gone worker's event).
   - **Do (optional):** add one sentence: "The code checks only Current
     (Coordinator.splitDone); the model also checks that the worker is up, which
     drops the same late events, so both go."
3. **Note**: `tla/mutations/` timing
   - With `-workers auto`, the state counts at which a violation is found vary from run
     to run (mine: DoneTooSoon 2,725, the Log's 2,411). The property did not vary.
     Nothing to do; the README does not quote state counts.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-03 04:07 | 42 | 161k |
| 1 | review | 2026-12-03 04:50 | 16 | 98k |
