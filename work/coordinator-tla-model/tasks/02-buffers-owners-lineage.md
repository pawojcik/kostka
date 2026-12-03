---
id: 02-buffers-owners-lineage
status: approved
depends_on: [01-runner-and-scan-model]
origin: planned
---

# 02: Shuffles, build sides, partition owners and lineage

## Goal

The model covers queries with shuffles and joins: buffer splits cut from outputs,
buffers read whole (build sides, per partition or all), partition owners and moves,
releasing buffers, and recovery from lineage through several pipelines, back to the
scans. TLC checks it on `MCShuffleJoin`, `MCBroadcast` and `MCTwoPerNode`. Serves G1
and G4.

## Context

Read the spec's **The model** (tokens, steps, properties, instances) and
**Bugs the check finds**. Start from `tla/KostkaProtocol.tla` as task 01 left it and
from `coordinator.ts`: `makeSplits`, `assignOwners`, `blocked`, `eligible`, `fill`,
`move`, `inputsOf`, `workerGone` (moving partitions), `needed`, `recover`, `release`;
`physical/buffer.ts` for modes, outputs and partitionings; the README's **Recovery**.

Add: buffer sources and the free cut of outputs into splits (`Ready`); `WholeInputs`;
`owners` and `Move`; partitions moving when a worker is gone; `Run` failing with
`lost` when a piece it reads is gone; `Recover` to a fixpoint, including released
outputs needed again; `Part` for shuffles. Properties: `ReadsAvailable`,
`WholeInputsComplete`, `ReleasedNotNeeded`, `OneOwner`, and `ExactlyOnce` extended to
the stream path through buffers.

## Acceptance criteria

1. `npm run tla` passes on `MCScan`, `MCShuffleJoin` (build and probe scans shuffled
   into 2 partitions sharing a partitioning, a join reading the build whole per
   partition, a gather; 2 workers on 2 nodes, 1 stop), `MCBroadcast` (a broadcast build
   read whole by every probe split; 2 workers, 1 stop) and `MCTwoPerNode`
   (`MCShuffleJoin` with one probe file and 2 workers on each of 2 nodes; the safety
   properties only), with no violation but the known bugs in `tla/KNOWN.md`, each in
   under 5 minutes here. Checked by: running it.
2. Each new step and property is reached: in `MCShuffleJoin`, states exist where a
   partition moved, where a split failed with `lost`, where a done pipeline is running
   again, and where a released output was needed again; in `MCTwoPerNode`, where one
   stop made two `WorkerGone`. Checked by: a temporary invariant per case that says it
   never happens, and TLC reporting each violated.
3. Every known bug added to `tla/KNOWN.md` names the property, the configuration, the
   counterexample in plain words step by step, the code it concerns, and why the code
   can take that behaviour; and it is listed in `tools/tla.mjs`. Checked by: review.
4. `README.md`'s model section explains the new state, steps and each new property by
   name, with what bug it would catch. Checked by: review.
5. The type check and `npm test` pass; `npm run build` succeeds.

## Log

### Round 1: implementation (2026-12-03)

**Commits:** `a59893a` (on `c1f6c58`). CI: https://github.com/pawojcik/kostka/actions/runs/47011146908

**What changed.** `tla/KostkaProtocol.tla`: whole inputs (`WholePart`, `WholeKeys`;
`Blocked` also waits for a buffer read whole to be complete: producer done and every
output of the partition available, as `Coordinator.blocked`); a split is sent with
`refs` and `whole` (where each output is), and `Run` fails with `lost` when any of
them is on a gone worker; `Move(p, y, w)` (as `Coordinator.move`, and it sends one
split of the partition in the same step, as `fill` does, so a partition cannot move
back and forth forever); `Needed` counts readers that read a buffer whole (any split
for `per: "all"`, the split of the partition otherwise), so `Recover` reaches released
build sides too. New properties: `ReadsAvailable` (an action property on the step that
sends a split), `WholeInputsComplete`, `ReleasedNotNeeded`, `OneOwner`. New instances:
`MCShuffleJoin`, `MCBroadcast`, `MCTwoPerNode`. `tools/tla.mjs` names the temporal
property violated while leaving out action properties (TLC names those itself).
README's model section: the plan's shape, the new state, `Move`, blocking, `Recover`
to a fixpoint, each new property, the instances, and why `Terminates` is not checked
on two of them.

**Criteria.**

1. `npm run tla` (8 min in all, on this Pi):
   `MCBroadcast: 1,898 distinct states, 27 s`, `MCScan: 108,362, 3 min 21 s`,
   `MCScanErrors: 4,734, 32 s`, `MCShuffleJoin: 60,717, 2 min 30 s`,
   `MCTwoPerNode: 18,267, 1 min 5 s`; every property holds in each. No known bug.
2. Temporary checks (in the scratchpad, not committed), each reported violated by TLC:
   on `MCShuffleJoin`, `NeverMoves` (action property: no `Move` step), `NeverLost`
   (no `SplitFailed` lost in the inbox), `NeverAgain` (action property: no pipeline
   goes from done to running) and `NeverReleasedNeeded` (no released output is
   `Needed`); on `MCTwoPerNode`, `NeverTwoGone` (fewer than 2 `WorkerGone` in the
   inbox). The released-needed counterexample is the expected one: P2 done (B0, B1
   released), P3 ready, a node stops, P2's split runs again and needs B1's and B0's
   released outputs.
3. No known bug was found, so `tla/KNOWN.md` and `KNOWN` are unchanged.
4. README: see above.
5. Type check passes; `npm test`: 355 passed; `npm run build` succeeds.

**Criterion changed (1).** Old: "`MCTwoPerNode` (`MCShuffleJoin` with 2 workers on each
of 2 nodes)". New: "(`MCShuffleJoin` with one probe file and 2 workers on each of 2
nodes; the safety properties only)". Why: with four workers the full plan had more
than 230,000 states after 8 minutes and was still growing (safety only, even with
worker symmetry, and with `QueueDepth` 1). With one probe file it has 18,267 states
and still covers what it is for: two workers per node, a stop making two
`WorkerGone`, owners and moves among four workers, recovery.

**Departures from the spec's design.**

- `Terminates` is checked on `MCScan`, `MCScanErrors` and `MCBroadcast`, not on
  `MCShuffleJoin` and `MCTwoPerNode`. Liveness checking (weak fairness of `Progress`)
  made TLC 4 to 5 times slower per state here: `MCShuffleJoin` with it was at 27,000
  of its 60,717 states after 8 minutes. A stuck query there still shows as a deadlock,
  unless a stop would get it going. `MCTwoPerNode` uses TLC symmetry (its workers are
  model values), which is not sound for liveness anyway.
- `MCShuffleJoin` has one build file (b1, partition 0), not two: a fourth file made
  286,589 states (11.5 min, `QueueDepth` 1, safety only). Its result pipeline reads
  the gather whole (as a final aggregate does), like `MCBroadcast`'s.
- `Ready` happens before any step but an urgent `Receive` (`ReadyPending`, `Idle`): the
  code makes a pipeline ready in the same step as the event that finished what it
  depends on (`complete` calls `schedule`), so states in between never happen in the
  code.
- `Progress` asks `Idle` once before `Run`, `Dispatch` and `Move` (each still has it):
  with `Move` added, `MCScan` took 4 min 34 s; with this, 3 min 21 s.

**Gotchas.**

- TLC splits every disjunction inside an action into separate branches and evaluates
  each, even when the first is TRUE: `ReadsFiles(p) \/ owners[...]` crashed on a file
  split (no owner). Use `IF ... THEN TRUE ELSE ...` in actions.
- `(*` inside a TLA+ comment opens a nested comment: `count(*)` in a header comment
  made the module unparsable ("EOF reached, possibly open comment").
- This Pi has 906 MB of RAM and about 400 MB free for Java. TLC does about 25,000 to
  35,000 distinct states a minute for safety, about 6,000 with liveness. Size new
  instances by that.
- `pkill -f <pattern>` killed the shell running it (the pattern is in its own command
  line); stop TLC by its pid.
- A `| tail` after `npm run tla` hides its progress until the end, and the harness
  moves a long command to the background after 3 minutes: write the output to a file,
  and follow `.cache/tla/<name>.out`.
- The worktree agent cannot edit the task file in the main checkout (the guard
  refuses it), as `LEARNINGS.md` says: this entry is in the scratchpad.

### Round 1: review of a59893a (2026-12-03)

**Verdict:** Changes needed (2 blocking)

**CI:** https://github.com/pawojcik/kostka/actions/runs/47011146908 on a59893a: passed
(`test` and `tla`; `MCShuffleJoin` 8 s and `MCTwoPerNode` 4 s there).

Here: the type check passes; `npm test` 355 passed (46.5 s); `npm run build` succeeds;
`npm run test:changed -- main` reaches no test file (the change is in `tla/`,
`tools/tla.mjs` and `README.md` only).

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `npm run tla` passes on the four instances, each under 5 min | Met as changed, but see findings 1 and 2 | CI run above; the Log's local times (all under 5 min). The change to `MCTwoPerNode` holds (finding 3); the two other departures break G1 |
| 2 | each new step and property is reached | Met, tested | I re-ran two of the temporary invariants on `MCShuffleJoin` with `-continue`: `NeverLost` (no `SplitFailed` lost in the inbox) and `NeverReleasedNeeded` (no released output is `Needed`) are both violated (2,782 and 60 times). The Log names the other three |
| 3 | known bugs in `tla/KNOWN.md` and `tools/tla.mjs` | Met (nothing to add) | no violation was found, so `KNOWN.md` and `KNOWN` are unchanged |
| 4 | README explains the new state, steps and each new property by name | Met | `README.md`, the model section: `Move`, blocked, `Recover` to a fixpoint, `ReadsAvailable`, `WholeInputsComplete`, `ReleasedNotNeeded`, `OneOwner`, each with the bug it catches. See finding 5 for the wrap |
| 5 | type check, `npm test`, build | Met, tested | run here, see above |

#### Domain concepts

No change in `src/`. The model's new concepts (`WholePart`, `WholeKeys`, `Blocked`,
`Move`, `Needed`, `Recover`, `owners`, the `refs`/`whole` of a sent split) each have a
comment that says what they are and which code they follow. I checked `Blocked`,
`Move`, `Needed` and `Recover` against `Coordinator.blocked`, `move`, `needed` and
`recover`: they match. `Move` sends one split where `fill` sends up to its room; the
others follow by `Dispatch`, so the model allows the code's behaviour (note, no
change needed).

#### Findings

1. **Blocking**: `tla/MCShuffleJoin.cfg:1-5`, `tla/MCTwoPerNode.cfg`, `README.md`
   (the `Terminates` paragraph after the instances)
   - **What:** `Terminates` is checked on no instance that has shuffle partitions,
     partition owners or `Move`. `MCScan`, `MCScanErrors` and `MCBroadcast` have one
     partition and no move. So the liveness of everything this task adds to owners is
     unchecked: a partition left with no owner that can run it, a split blocked
     forever, a `Move` that leads nowhere. The README's fallback ("a stuck query still
     shows as a deadlock") does not hold before the stop: while `stops < MaxStops`,
     `StopNode` is always enabled, so TLC never reports a deadlock in a state with no
     stop yet, whatever is stuck.
   - **Why:** G1 says the model states the safety **and liveness** properties and TLC
     checks them; exit criterion 1 asks for no violation of any property in
     **Properties** on these instances. The 5-minute limit does not force the gap: a
     smaller shuffle-join instance fits.
   - **Do:** check `Terminates` on a shuffle join with 2 workers (numbers, no
     symmetry). I measured two shapes here, both with every safety property and
     `Terminates`, and no violation: `MCShuffleJoin` with probe files `<<"a1">>` only:
     3,589 states, 38 s; and with build files `<<"b1", "b2">>`, probe `<<"a1">>`, all
     to partition 0: 22,701 states, 3 min 3 s. Either add such an instance (for
     example `MCShuffleJoinLive`, `EXTENDS MCShuffleJoin`, with its own `MCPipes` and
     `MCPart`) or make `MCShuffleJoin` that shape, and keep `MCTwoPerNode` safety-only
     (symmetry). Rewrite the README paragraph: which instance checks `Terminates` for
     the shuffle join, and drop the deadlock claim, or say exactly when it holds.
2. **Blocking**: `tla/MCShuffleJoin.tla:11-12, 27`, `tla/MCBroadcast.tla:16-17`
   - **What:** in every instance, a buffer read whole has at most one output in the
     partition a split reads (`MCShuffleJoin`: only `b1`; `MCBroadcast`: only `b1`;
     `MCTwoPerNode`: only `b1`). With one output, "every output is available" and
     "some output is available" are the same thing, so `WholeInputsComplete` ("saw
     every output of its partition") and the second half of `Blocked` ("an output of
     the partition is not available") cannot catch the bug they are for: a split
     dispatched with part of a build side, after only one of its outputs was lost.
     Changing `\E k ... # "available"` to `\A k ...` in `Blocked` (line 210) would
     pass every instance.
   - **Why:** the goal's "buffers read whole (build sides, per partition or all)" and
     `WholeInputsComplete`'s promise; a check that can never fail breaks a goal
     (`LEARNINGS.md`, "Reviewers approve with should-fix findings that break a goal").
     The one-build-file departure is what loses this case.
   - **Do:** give at least one instance two outputs in a partition read whole, and
     one in each mode: `MCBroadcast` with build files `<<"b1", "b2">>` and probe
     `<<"a1">>` (I measured 1,870 states, 34 s, every property holds), and a shuffle
     join with two build files in one partition (the second shape of finding 1 does
     both). Then check that the `\A` mutation above is caught (by
     `WholeInputsComplete` or `ReadsAvailable`), and say so in the Log.
3. **Note**: `tla/MCTwoPerNode.tla`: the change to criterion 1 holds. With one probe
   file it still has two workers per node, worker and node ids that differ, and one
   stop making two `WorkerGone` (criterion 2). Only partition 0 is in use there, so it
   says nothing about two partitions; `MCShuffleJoin` covers that for safety.
4. **Should fix**: `tla/MCScan.cfg:12-18`
   - **What:** `MCScan` checks only the old properties, not `ReadsAvailable`,
     `ReleasedNotNeeded` and `OneOwner`, which apply to it (a gather read as a stream,
     cut freely into splits; an owner of its one partition; a released buffer).
   - **Why:** exit criterion 1 asks for no violation of any property on each
     instance; `MCScan` is the only instance with a free cut of more than one output.
   - **Do:** add them to `MCScan.cfg` (and `MCScanErrors.cfg`) if `MCScan` stays under
     5 minutes here; if not, say why in the `.cfg` comment.
5. **Should fix**: `README.md`, the paragraph that starts "`Terminates` is a
   **liveness** property"
   - **What:** it ends with a short line ("a node would get it going again.") and the
     next paragraph ("`MCTwoPerNode`'s workers are TLC **model values**") follows with
     no blank line, so Markdown joins them into one paragraph.
   - **Why:** `LEARNINGS.md`, "Edited paragraphs are left wrapped badly".
   - **Do:** when rewriting it for finding 1, put a blank line between the two
     paragraphs and rewrap each to the file's width.

### Round 2: answers to review 1 (2026-12-03)

**Commits:** `fba44f7` (on `a59893a`). CI: https://github.com/pawojcik/kostka/actions/runs/47016707690 (test and tla passed).

`npm run tla` here, every property holds in each configuration:

| Configuration | Distinct states | Time |
|---|---|---|
| MCBroadcast | 1,870 | 36 s |
| MCScan | 108,362 | 3 min 40 s |
| MCScanErrors | 4,734 | 38 s |
| MCShuffleJoin | 60,717 | 2 min 26 s |
| MCShuffleJoinLive | 22,701 | 3 min 25 s |
| MCTwoPerNode | 18,267 | 55 s |

`npm test`: 355 passed.

1. **Fixed (blocking).** There is a new instance, `tla/MCShuffleJoinLive.tla` and
   `.cfg`, that EXTENDS MCShuffleJoin and uses the reviewer's shape: build files b1 and
   b2, probe file a1, all in partition 0. It checks every safety property and
   `Terminates`, with integer workers and no symmetry. `MCShuffleJoin` (two partitions
   in use) and `MCTwoPerNode` (symmetry) still check safety only. The README now says
   that `MCShuffleJoinLive` checks `Terminates` on a shuffle join with owners and
   `Move`. I dropped the deadlock claim. The `MCShuffleJoin.cfg` comment now points to
   `MCShuffleJoinLive`.
2. **Fixed (blocking), with a finding about the mutation.**
   - `MCBroadcast` now has build files b1 and b2 and probe file a1, so the buffer it
     reads whole has two outputs. `MCShuffleJoinLive` has two build outputs in the
     partition its join split reads.
   - **The `\E` to `\A` mutation at `KostkaProtocol.tla:210` alone is not caught, and
     it cannot be.** Both new instances pass with it. Here is why. A build output
     stops being available in only two ways:
     - It is lost while a reader is pending or queued. Then `Recover`, in the same
       step, runs the split that made it again, so its producer is no longer done.
       The first half of the whole-input check (`pipeStatus[producer] # "done"`)
       already blocks the split.
     - It is released. That happens only when every reader is done, so no split is
       left to dispatch.

     So in the model, as in `Coordinator.blocked` (which has the same two checks), the
     second half of the check only matters when the first half is gone.
   - **What I ran instead** (scratchpad copies of the model, now reverted):
     - (a) Mutation: drop the producer check and use `\A`. `ReadsAvailable` reports a
       violation on `MCShuffleJoinLive` and on `MCBroadcast`. On the old one-output
       broadcast (b1, a1) the same mutation passes: 406 states, no error.
     - (b) Mutation: (a), plus a coordinator that sends only the available outputs
       (`WholeKeys` keeps only those), checked without `ReadsAvailable`.
       `WholeInputsComplete` reports a violation on `MCShuffleJoinLive` and on
       `MCBroadcast`. On the one-output broadcast it passes.

     So the two-output instances are what make `WholeInputsComplete` and
     `ReadsAvailable` able to fail on a partial build side.
3. **Fixed (should fix).** `MCScan.cfg` and `MCScanErrors.cfg` now also check
   `ReleasedNotNeeded`, `OneOwner` and `ReadsAvailable`. `MCScan` takes 3 min 40 s.
   `MCScan.cfg` says why `WholeInputsComplete` is left out: nothing in it reads a
   buffer whole.
4. **Fixed (should fix).** The README's `Terminates` paragraph and its `MCTwoPerNode`
   symmetry paragraph are now separate paragraphs, and both are rewrapped. The Tests
   section lists `MCShuffleJoinLive`.

Also: `tools/tla.mjs` printed a run of 59.6 s as "0 min 0 s". It now takes the
minutes from the rounded seconds as well.

**Departures, updated from Round 1.**
- `Terminates` is now checked on `MCScan`, `MCScanErrors`, `MCBroadcast` and
  `MCShuffleJoinLive`. It is not checked on `MCShuffleJoin` (liveness would take more
  than 5 minutes) or on `MCTwoPerNode` (symmetry).
- `MCShuffleJoin` keeps one build file, for its size. The two-build-file case is
  covered by `MCShuffleJoinLive`.
- The Round 1 claim that "a stuck query still shows as a deadlock" was wrong while
  `StopNode` is enabled, and it is withdrawn.

**Gotchas.**
- A safety-only run of a mutated model can go on without end. With the producer check
  dropped, a split can fail with lost and be sent again forever, with a new attempt
  each time. Keep `ReadsAvailable` in, or set a timeout.

### Round 2: review of a59893a..fba44f7 (2026-12-03)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47016707690 on fba44f7: passed.

Here: the type check passes; `npm test` 355 passed (44.8 s); `npm run build`
succeeds; `npm run test:changed -- main` reaches no test file (the change is in
`tla/`, `tools/tla.mjs` and `README.md` only).

#### Review 1's findings

1. **Resolved.** `tla/MCShuffleJoinLive.tla` and `.cfg` check `Terminates` and every
   safety property on a shuffle join with owners and `Move` (integer workers, no
   symmetry); CI ran it. The README drops the deadlock claim and names the instance
   that checks liveness.
2. **Resolved.** `MCBroadcast` and `MCShuffleJoinLive` now have two outputs in the
   partition a split reads whole. I checked the implementor's claim and the
   mutations it ran instead (scratchpad copies of `tla/`, not committed):
   - **The claim holds.** I added a temporary invariant, "a pending split whose
     whole input's producer is done finds every output of its partition
     available". It holds on `MCBroadcast` (1,870 states), `MCShuffleJoinLive`
     (22,701) and `MCTwoPerNode` (18,267). So the second half of `Blocked` is implied
     by the first in every reachable state: `HandleGone` marks outputs lost and
     `Recover` sets the producer running in the same step, and `ToRelease` waits for
     every reader. `Coordinator.blocked` has the same two checks, and its
     `workerGone` calls `recover` in the same call. The `\E` to `\A` mutation alone
     passes both instances here as well, as expected.
   - **Mutation (a) shows the instances can catch a partial build side.** With the
     producer check dropped and `\A` at line 210, `ReadsAvailable` is violated on
     `MCBroadcast` and on `MCShuffleJoinLive`. The `MCBroadcast` counterexample is
     the case finding 2 was about: a node stops, b1's output is lost, b2's output is
     still available, and the probe split is sent. I did not re-run mutation (b);
     (a) and the invariant above are enough.
3. Note, nothing to do.
4. **Resolved.** `MCScan.cfg` and `MCScanErrors.cfg` check `ReleasedNotNeeded`,
   `OneOwner` and `ReadsAvailable`; `MCScan.cfg` says why `WholeInputsComplete` is
   left out.
5. **Resolved.** The two README paragraphs are separate and rewrapped.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `npm run tla` passes on every instance, each under 5 min | Met, tested | CI run above; the Log's local times (all under 5 min; `MCShuffleJoinLive` 3 min 25 s, `MCScan` 3 min 40 s). The changed criterion holds (review 1, finding 3) |
| 2 | each new step and property is reached | Met, tested | review 1 (temporary invariants violated); unchanged by this round |
| 3 | known bugs in `tla/KNOWN.md` and `tools/tla.mjs` | Met (nothing to add) | no violation found |
| 4 | README explains the new state, steps and properties | Met | `README.md`, the model section; the instance list and the Tests section name `MCShuffleJoinLive` |
| 5 | type check, `npm test`, build | Met, tested | run here, see above |

#### Domain concepts

No change in `src/`. New in this round: the instance `MCShuffleJoinLive`, whose
header comment says what it is and why it exists (liveness on a shuffle join, two
build outputs in one partition). The `duration` fix in `tools/tla.mjs` is small and
commented.

#### Findings

6. **Should fix**: `tla/KostkaProtocol.tla:202-210` (the comment on `Blocked`) and
   `README.md:910-912`
   - **What:** the second half of `Blocked` ("an output of the partition is not
     available") never decides anything in the model: it is implied by the first
     half, as this round showed. Nothing in the model or the README says so, so a
     reader will think that `WholeInputsComplete` guards it, and a later change that
     drops the producer check (for example to start a build early) will look safe.
   - **Why:** the claim was argued in the Log, which a reader of the model does not
     see; "assert what must hold" (`AGENTS.md`).
   - **Do:** add the claim as an invariant that TLC checks, for example
     `WholeReadsWait == \A i \in SplitIds : splits[i].status = "pending" => \A wi \in
     Pipes[splits[i].pipeline].wholeInputs : pipeStatus[Bufs[wi.buffer].producer] =
     "done" => \A k \in OutputsOf(wi.buffer, WholePart(splits[i], wi)) :
     outputs[k].status = "available"`, in `MCBroadcast.cfg` and
     `MCShuffleJoinLive.cfg` (it holds there, and costs no new states). Say in the
     comment on `Blocked`, and in one sentence of the README, that the output check
     is a second guard: a lost output's producer runs again in the same step.
     This can go into a later task of the project if this one is merged now.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-03 00:21 | 123 | 305k |
| 1 | review | 2026-12-03 02:25 | 13 | 118k |
| 2 | implement | 2026-12-03 02:40 | 26 | 45k |
| 2 | review | 2026-12-03 03:08 | 11 | 101k |
