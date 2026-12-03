---
id: 03-limit-and-filters
status: approved
depends_on: [02-buffers-owners-lineage]
origin: planned
---

# 03: Limits and runtime filters

## Goal

The model covers a `Limit`'s gather that skips the producer's pending splits once it
holds enough, and scans whose runtime filter leaves out files. TLC checks it on
`MCLimit`. Serves G1 and G4.

## Context

Read the spec's **The model** (`Enough`, `EnoughRows`, runtime filters as fewer file
splits). Start from `tla/KostkaProtocol.tla` as task 02 left it and from
`coordinator.ts`: `enough`, `makeSplits` (files ruled out by a filter), and how
`recover` treats skipped splits; `OutputBuffer.enough` in `physical/buffer.ts`.

Carried over from the review of task 02 (finding 6, should fix): the second half of
`Blocked` ("an output of the partition is not available") is implied by the first (the
producer is done), because `Recover` re-runs a lost output's producer in the same step.
Add that claim as an invariant TLC checks on `MCBroadcast` and `MCShuffleJoinLive`
(for example `WholeReadsWait == \A i \in SplitIds : splits[i].status = "pending" =>
\A wi \in Pipes[splits[i].pipeline].wholeInputs :
pipeStatus[Bufs[wi.buffer].producer] = "done" => \A k \in OutputsOf(wi.buffer,
WholePart(splits[i], wi)) : outputs[k].status = "available"`), and say in the comment
on `Blocked` and in one sentence of the README that the output check is a second
guard.

## Acceptance criteria

1. `npm run tla` passes on every configuration, now with `MCLimit` (a scan into a
   `Limit`'s gather with `Enough` less than the files' tokens; 2 workers, 1 stop), with
   no violation but the known bugs in `tla/KNOWN.md`, each in under 5 minutes here.
   Checked by: running it.
2. `EnoughRows` holds, and `ExactlyOnce` applies only to queries with no `Limit`. In
   `MCLimit` a state exists where splits were skipped and then a node stopped. Checked
   by: a temporary invariant saying it never happens, and TLC reporting it violated.
3. A pipeline whose plan has a runtime filter may become ready with fewer file splits
   than files, and one without may not. Checked by: a configuration or temporary
   invariant showing both, reported in the Log.
4. `README.md`'s model section explains the `Limit` and runtime filters and
   `EnoughRows` by name. Checked by: review.
5. The type check and `npm test` pass; `npm run build` succeeds.
6. `WholeReadsWait` (or an invariant with the same meaning) is checked on
   `MCBroadcast` and `MCShuffleJoinLive` and holds; the comment on `Blocked` and the
   README say the output check is a second guard. Checked by: running it, and review.

## Log

### Round 1: implementation (2026-12-03)

**Commits:** 05eb8c3 (one commit on d13127c). CI run of the last one: https://github.com/pawojcik/kostka/actions/runs/47021193773 (passed: type check, full tier, `npm run tla`).

**Assumptions checked.** `Coordinator.enough` (coordinator.ts:493) runs after every
`SplitDone` of a pipeline whose sink has `enough`, sums the rows of the gather's
*available* outputs, and skips every pending split; queued ones still run.
`makeSplits` (coordinator.ts:190) drops files a runtime filter rules out; for a
buffer it takes `ofPartition(part)` with rows > 0, which includes outputs that are
not available. `recover` runs again only `done` splits, so a skipped split never runs
again. `enough` is set only by `Planner.limit` on a gather (planner.ts:158), whose
reader reads it whole. All as the task assumed.

**Design.**
- `KostkaProtocol.tla`: the two `ASSUME`s that refused `Enough` and `filtered` are
  gone; new ones say `Enough` is on a gather, one Limit per plan at most, its producer
  a scan (so `TokensInto` can leave out skipped files simply), and only a scan is
  `filtered`.
- `KeptFiles(p)`: a filtered scan's splits are any subset of its files, in plan
  order (none too: the pipeline is then done at once, as `Ready` already did for no
  splits).
- `SkipForEnough` in `AcceptDone`: after the outputs are recorded, if the sink has
  `Enough` and its available outputs hold that many tokens (`SumTokens`, a sum as
  the code sums rows), every pending split of the pipeline is skipped; then the
  "every split done or skipped" check completes it, as in the code.
- `ExactlyOnce` applies only when `~Limited`; `EnoughRows` (query done with a Limit:
  no duplicates, result tokens within `Expected`, at least `min(Enough, |Expected|)`).
- `TokensInto` (for `WholeInputsComplete`) now counts the files made into splits and
  not skipped, instead of all the plan's files: with a filter or a Limit, a reader
  of the buffer whole gets only those.
- `WholeReadsWait` (the carried-over finding 6 of task 02), checked on `MCBroadcast`
  and `MCShuffleJoinLive`; the comment on `Blocked` and the README's `Dispatch` say
  the output check is a second guard.
- `MCLimit`: a scan of 3 files into a Limit's gather with `Enough` 2, the result
  pipeline reading it whole; 2 workers on 2 nodes, `QueueDepth` 2, 1 stop. Every
  property, `Terminates` too.
- `MCBroadcast`'s probe scan now has a runtime filter (the realistic place: the
  broadcast join's build keys filter the probe's files), so a filtered scan is in a
  committed configuration, ExactlyOnce and WholeInputsComplete included.

**A real bug, recorded (`tla/KNOWN.md`, `KNOWN` in `tools/tla.mjs`).** TLC found
`ReleasedNotNeeded` violated on `MCLimit` in 13 steps: splits 1 and 3 done, split 2's
`SplitDone` on its way, W1's node stops, so split 3's output is lost and `recover`
puts split 3 back to pending; then split 2's `SplitDone` makes the gather hold 2
tokens and `enough` skips split 3. Its lost output is never made again; the reader's
split (made from every output, the lost one too) is blocked forever. In the code the
simulation would end with "the query is stuck: nothing can happen". Not fixed (spec:
a fix is a separate project).

**Departure: a second Limit configuration, `MCLimitSafety`.** TLC stops at the first
violation, so `MCLimit` explores only 2,623 states before the bug, and `EnoughRows`
would be checked only there. `MCLimitSafety` (EXTENDS MCLimit) checks every safety
property but `ReleasedNotNeeded` on all 6,144 states, with `CHECK_DEADLOCK FALSE`
(the bug's stuck query is a deadlock) and no `Terminates` (the bug breaks it). Its
header says it is removed, and its checks go back into `MCLimit`, when the bug is
fixed. So a Limit plan's `Terminates` is not checked anywhere until then.

**Fix in `tools/tla.mjs`:** `listed()` took a keyword to be `[A-Z]+`, so
`CHECK_DEADLOCK FALSE` was read as two property names; now `[A-Z_]+`.

**Criteria.**
1. `npm run tla`, every configuration (this Pi), exit 0: `MCBroadcast` 2,042 states,
   32 s; `MCLimit` 2,398 states, 29 s, known bug (`ReleasedNotNeeded`);
   `MCLimitSafety` 6,144 states, 28 s; `MCScan` 108,362, 4 min 6 s; `MCScanErrors`
   4,734, 35 s; `MCShuffleJoin` 60,717, 2 min 32 s; `MCShuffleJoinLive` 22,701,
   3 min 25 s; `MCTwoPerNode` 18,267, 1 min 4 s. (`MCLimit`'s count varies a little
   from run to run: with several TLC workers it stops at the first violation found.)
2. `EnoughRows` holds on `MCLimitSafety` (every state), and `ExactlyOnce` is
   `query = "done" /\ ~Limited => …`. A temporary action property
   `NoStopAfterSkip == [][Skipped => stops' = stops]_vars` on `MCLimit` was reported
   violated (a split skipped in state 8, a node stopped in state 10). Mutation:
   `held >= enough - 1` in `SkipForEnough` makes TLC report `EnoughRows` violated on
   `MCLimitSafety` (837 states).
3. Temporary invariants on `MCBroadcast` (safety only), `AllFiles(p) == ReadsFiles(p)
   /\ pipeStatus[p] # "waiting" => |splits of p| = Len(files)`: `\A p : ~filtered
   => AllFiles(p)` holds (2,042 states); `\A p : filtered => AllFiles(p)` is
   violated (P1 ready with no split, done at once, state 9).
4. README, The model: the plan's shape (`Enough`, `filtered`), `Ready`, `Receive`
   (skipped), `ExactlyOnce` (no Limit), `EnoughRows`, `WholeReadsWait`, instances
   `MCBroadcast` (filter), `MCLimit`, `MCLimitSafety`, the known bug; the Tests
   section's list of configurations.
5. Type check and `npm test` pass (local tier: 355 tests, 355 passed); `npm run build` succeeds.
6. `WholeReadsWait` in `MCBroadcast.cfg` and `MCShuffleJoinLive.cfg`, holds on both
   (results in 1). Mutation: `HandleGone` without `Recover` makes TLC report
   `WholeReadsWait` violated on `MCBroadcast` (337 states). The `Blocked` comment and
   the README's `Dispatch` say the output check is a second guard.

**Gotchas.**
- A Limit plan can't be checked whole while its known bug stands: TLC stops at the
  first violation, so a second configuration without that property is needed to
  check the rest.
- `tools/tla.mjs` misread `CHECK_DEADLOCK FALSE` as property names (keyword regex
  without `_`).
- The worktree guard refuses a `python3 - <<EOF` heredoc and `grep … | cut` with a
  `$S` variable: use the Edit/Write tools and literal paths.

### Round 1: review of 05eb8c3..05eb8c3 (2026-12-03)

**Verdict:** Changes needed (1 blocking)

**CI:** https://github.com/pawojcik/kostka/actions/runs/47021193773 on 05eb8c37ef8788bbb2a44cb2c53747277aae2660: passed (`tla` and `test` jobs).

Checks run in the worktree: the type check passes; `npm test` 355 of 355 pass (45 s);
`npm run build` succeeds; `npm run test:changed -- main` reaches no test (only `tla/`,
`tools/tla.mjs` and `README.md` changed). `npm run tla -- MCLimit`: 2,408 states,
29 s, known bug `ReleasedNotNeeded`; `npm run tla -- MCLimitSafety`: 6,144 states,
20 s, every property holds.

**The known bug is real.** I followed the counterexample through
`src/engines/kostka/coordinator/coordinator.ts`. W1's node stops while split 2's
`SplitDone` (from W0) is on its way. `workerGone` (l. 521) marks split 3's output lost
and keeps its `rows`; `needed` (l. 583) is true because P1 is still `waiting`; so
`recover` (l. 604) puts split 3 back to `pending`. Split 2's `SplitDone` then reaches
`splitDone`, which calls `enough` (l. 487). `enough` (l. 493) sums the rows of the
*available* outputs only (splits 1 and 2: enough for the Limit) and skips every
`pending` split, with no check of whether it is running again. Split 3 is now
`skipped`, so P0 completes (l. 488) and `schedule` makes P1 ready. `makeSplits`
(l. 208) keeps every output with `rows > 0`, the lost one too, in P1's one split.
`Planner.limit` (`physical/planner.ts:158`) makes that reader `BufferSource(ex, true)`,
whole, as the model has it. `blocked` refuses that split forever, and `recover` never
runs split 3 again, since it runs only `done` splits (l. 613). `sim.ts:330` then throws
"the query is stuck: nothing can happen". Every step is one the simulation can take:
a node stop between two deliveries, with the surviving worker's event still in the
loop. `tla/KNOWN.md` says this step by step and names the code.

**The departure (`MCLimitSafety`).** It adds coverage: without it, `EnoughRows` would
be checked only on the ~2,400 states before the first violation. Leaving
`ReleasedNotNeeded` out and setting `CHECK_DEADLOCK FALSE` there is the right way to
see the states after the bug, and the known bug is still recorded and expected on
`MCLimit`, as **Bugs the check finds** asks. But it leaves one gap that breaks a goal:
finding 1.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `npm run tla` passes with `MCLimit`, only known bugs, < 5 min each | Met, tested | CI run above; I reran `MCLimit` (29 s, known bug) and `MCLimitSafety` (20 s) |
| 2 | `EnoughRows` holds; `ExactlyOnce` only with no Limit; skip-then-stop state exists | Met, tested | `EnoughRows` holds on all 6,144 states of `MCLimitSafety`; `ExactlyOnce` is guarded by `~Limited` (`KostkaProtocol.tla`). I reran the temporary `NoStopAfterSkip == [][AnySkipped => stops' = stops]_vars` on `MCLimitSafety`: violated |
| 3 | a filtered scan may be ready with fewer file splits, an unfiltered one may not | Met, tested | I reran the temporary invariants on `MCBroadcast` (safety only): `Unfiltered` holds on 2,042 states, `Filtered` is violated |
| 4 | README explains Limit, runtime filters, `EnoughRows` by name | Met, but one sentence is false | README "The model": `Enough`, `filtered`, `Ready`, `Receive`, `EnoughRows`, `MCLimit`, the known bug. README.md:1072 says `MCLimit` checks `Terminates`: see finding 1 |
| 5 | type check, `npm test`, build | Met, tested | ran them (above) |
| 6 | `WholeReadsWait` on `MCBroadcast` and `MCShuffleJoinLive`; second guard in comment and README | Met, tested | `tla/MCBroadcast.cfg`, `tla/MCShuffleJoinLive.cfg`; both pass in CI; the comment on `Blocked` and README's `Dispatch` say it |

#### Domain concepts

No change to `src/`. The model's new definitions:

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `KeptFiles`, `SplitChoices` | added, changed | ✓ | ✓ (ASSUME: only a scan is `filtered`) | criterion 3's temporary invariants |
| `SkipForEnough`, `SumTokens`, `AcceptDone` | added, changed | ✓ | ✓ (ASSUMEs: Enough on a gather over a scan, one Limit) | `EnoughRows` mutation (Log); no liveness check: finding 1 |
| `EnoughRows`, `Limited`, `ExactlyOnce` | added, changed | ✓ | ✓ | ✓ |
| `TokensInto` | changed | ✓ | ✓ | via `WholeInputsComplete` on `MCBroadcast` (filtered) and `MCLimitSafety` |
| `WholeReadsWait` | added | ✓ | ✓ | ✓ (the Log's `HandleGone` without `Recover` mutation) |

#### Findings

1. **Blocking**: `tla/MCLimitSafety.cfg:3`, `tla/MCLimit.cfg:27`, `README.md:1072`
   - **What:** `Terminates` is never checked on a plan with a Limit, not even on the
     behaviours where the known bug can't happen. On `MCLimit`, TLC stops at the
     `ReleasedNotNeeded` violation before it checks any temporal property. And on
     `MCLimitSafety`, `Terminates` is left out and the deadlock check is off. So a
     liveness bug in the new steps goes unseen. I checked this with a mutation, in a
     copy of `tla/`: `AcceptDone` completes a pipeline only when every split is
     `"done"` (not `"skipped"`), so a Limit query never ends. `MCLimitSafety` passes
     (4,962 states, no error). Only `MCLimit`'s deadlock check catches it, and only
     because the deadlock comes before the known bug in TLC's search. A liveness
     bug that shows up only after a stop would be missed. README.md:1072 says
     `MCLimit` checks `Terminates` "on their plans", and that is not true.
   - **Why:** G1 promises that TLC checks the safety and liveness properties on
     small instances. Exit criterion 1 promises "no violation of any property except
     the known bugs". The known bug needs a node stop, so it doesn't excuse leaving
     `Terminates` unchecked on the Limit behaviours with no stop. (LEARNINGS:
     a finding that breaks a goal's promise, such as a check that never runs, is
     blocking.)
   - **Do:** add a configuration `MCLimitLive` (`EXTENDS MCLimit`, the same plan)
     with `MaxStops = 0`. Give it every property of `MCLimit.cfg`: `ReleasedNotNeeded`,
     `Terminates` and the deadlock check stay on. The known bug needs a stop, so this
     configuration has no violation. I ran it: 518 states, 19 s, no error. With the
     mutation above, it reports `Terminates` violated even with the deadlock check
     off. Add it to `npm run tla` and README's lists of configurations (the model's
     instances and Tests). Then fix README.md:1072 to say that `MCLimitLive` checks
     `Terminates` on the Limit plan without a stop, and that with a stop `Terminates`
     is not checked until the known bug is fixed. Say the same in the header comment
     of `tla/MCLimitSafety.cfg`.
2. **Note**: `tla/KNOWN.md`, `tools/tla.mjs` `KNOWN`
   - While the bug stands, `MCLimit` is checked only up to the first
     `ReleasedNotNeeded` violation. So a second, different way to break
     `ReleasedNotNeeded` on a Limit plan after a stop would be hidden behind it.
     That is what **Bugs the check finds** accepts. `KNOWN.md` could say it in one
     sentence, so whoever fixes the bug expects other violations to show up.
3. **Note**: `tools/tla.mjs:104`, the `listed()` keyword regex fix (`[A-Z_]+`)
   - It is right and needed for `CHECK_DEADLOCK`. It is outside the task's goal,
     but the new configuration needs it.

### Round 2: answers to review 1 (2026-12-03)

**Commit:** 21a7755. CI run: https://github.com/pawojcik/kostka/actions/runs/47024533692 (passed).

1. **Blocking, fixed (21a7755).** New `tla/MCLimitLive.tla` (EXTENDS MCLimit) and
   `tla/MCLimitLive.cfg`: MCLimit's plan with `MaxStops = 0`, every property of
   `MCLimit.cfg` (`ReleasedNotNeeded`, `Terminates`), deadlock check on.
   `npm run tla -- MCLimitLive MCLimit MCLimitSafety`: MCLimitLive 518 states, 19 s,
   every property holds; MCLimit 2,373 states, 29 s, known bug; MCLimitSafety 6,144
   states, 26 s. Mutation (reverted): `AcceptDone` completes a pipeline only when
   every split is `"done"`. With it, `npm run tla -- MCLimitLive` reports a deadlock
   (275 states), and with `CHECK_DEADLOCK FALSE` added (a temporary copy of the cfg in
   the scratchpad) TLC reports "Temporal properties were violated" (`Terminates`, the
   only temporal property besides the action property). README: `MCLimitLive` is in
   the model's instances and in the Tests section's list. The sentence that said
   `MCLimit` checks `Terminates` now says `MCLimitLive` checks it with no stop, and
   that with a stop it is not checked until the known bug is fixed. The
   `MCLimitSafety.cfg` header says the same.
2. **Note, done (21a7755).** `tla/KNOWN.md` now says that while the bug stands,
   `MCLimit` stops at its first `ReleasedNotNeeded` violation, so another way to break
   `ReleasedNotNeeded` (or `Terminates`) after a stop is hidden, and whoever fixes it
   should expect other violations to show up.
3. **Note:** nothing to change (the `listed()` regex fix stays).

Type check and `npm test` (355 of 355) pass.

### Round 2: review of 05eb8c3..21a7755 (2026-12-03)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47024533692 on 21a77555defc8c8ef9a9c2cd1a4320b4cb49d4b2: passed (`tla` and `test` jobs). Its `tla` log lists every configuration, `MCLimitLive` among them (518 states, every property holds), and `MCLimit` with its known bug.

Checks run in the worktree: the type check passes; `npm test` 355 of 355 pass (44 s);
`npm run build` succeeds; `npm run test:changed -- main` reaches no test (only `tla/`,
`tools/tla.mjs` and `README.md` changed). `npm run tla -- MCLimitLive`: 518 states,
25 s, every property holds.

#### Earlier findings

1. **Resolved.** `tla/MCLimitLive.tla` and `tla/MCLimitLive.cfg` check MCLimit's plan
   with `MaxStops = 0`, every property (`ReleasedNotNeeded`, `Terminates`), and the
   deadlock check on. `tools/tla.mjs` runs every `MC*.cfg`, so `npm run tla` picks it
   up (seen in the CI log). I checked that it catches a liveness bug in the Limit
   steps: in a copy of `tla/` in the scratchpad, `AcceptDone` completes a pipeline only
   when every split is `"done"` (`KostkaProtocol.tla:538`, `"skipped"` removed), and a
   copy of `MCLimitLive.cfg` with `CHECK_DEADLOCK FALSE`. TLC reports "Temporal
   properties were violated" (422 states). So `Terminates` itself catches it, not only
   the deadlock check. README.md (the model's instances, the liveness paragraph and
   the Tests list) and the header of `tla/MCLimitSafety.cfg` now say that `Terminates`
   is checked on the Limit's plan only with no stop, until the known bug is fixed.
   The false sentence about `MCLimit` is gone.
2. **Resolved.** `tla/KNOWN.md` says that `MCLimit` stops at the first violation, so
   other violations after a stop are hidden, and whoever fixes the bug should expect
   them.
3. **Resolved** (a note; the `listed()` regex fix stays, and `MCLimitSafety.cfg` needs
   it).

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `npm run tla` passes with `MCLimit`, only known bugs, < 5 min each | Met, tested | CI run above; I reran `MCLimitLive` (25 s) |
| 2 | `EnoughRows` holds; `ExactlyOnce` only with no Limit; skip-then-stop state exists | Met, tested | unchanged since review 1 (`MCLimitSafety`, the temporary `NoStopAfterSkip`); `EnoughRows` now also on `MCLimitLive` |
| 3 | a filtered scan may be ready with fewer file splits, an unfiltered one may not | Met, tested | unchanged since review 1 (temporary invariants on `MCBroadcast`) |
| 4 | README explains Limit, runtime filters, `EnoughRows` by name | Met | README "The model"; the sentence of finding 1 is fixed |
| 5 | type check, `npm test`, build | Met, tested | ran them (above) |
| 6 | `WholeReadsWait` on `MCBroadcast` and `MCShuffleJoinLive`; second guard in comment and README | Met, tested | both hold in the CI log; unchanged since review 1 |

#### Domain concepts

No change to `src/`, and no new definition in the model in this round.
`MCLimitLive` is a configuration, not a concept: its header says what it checks and why.

#### Findings

None new.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-03 03:19 | 33 | 178k |
| 1 | review | 2026-12-03 03:52 | 7 | 102k |
| 2 | implement | 2026-12-03 03:59 | 5 | 16k |
| 2 | review | 2026-12-03 04:04 | 3 | 70k |
