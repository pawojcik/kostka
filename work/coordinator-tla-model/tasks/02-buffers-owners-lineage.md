---
id: 02-buffers-owners-lineage
status: in-review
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

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-03 00:21 | 123 | 305k |
