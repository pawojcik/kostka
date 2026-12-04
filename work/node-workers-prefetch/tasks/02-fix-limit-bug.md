---
id: 02-fix-limit-bug
status: approved
depends_on: [01-ci-matrix-and-tla-tiers, 10-local-tier-under-a-minute]
origin: planned
---

# 02: A Limit no longer skips a split that recovery put back to run again

## Goal

The known bug in `tla/KNOWN.md` is fixed in the code and the model: a `Limit` query
whose node stops between `SplitDone`s gives the right rows instead of getting stuck,
and `MCLimit` checks every property, `Terminates` included. Serves G1.

## Context

- Spec: "The model first" (the `Limit` bug bullet).
- `tla/KNOWN.md`: the counterexample step by step, the code it concerns, and two
  candidate fixes (skip only splits that never ran, attempt 0; or leave the outputs of
  skipped splits out of a reader's splits). Choose the one that keeps `EnoughRows`
  and lets `MCLimit` pass with `Terminates`; say why in the Log.
- Code: `Coordinator.enough`, `Coordinator.makeSplits`, `Coordinator.recover` in
  `src/engines/kostka/coordinator/coordinator.ts`. Model: the `Enough` step in
  `tla/KostkaProtocol.tla`; `tla/MCLimit.cfg`, `MCLimitSafety`, `MCLimitLive`;
  `KNOWN` in `tools/tla.mjs`.
- Removing the bug may show other violations it hid (`KNOWN.md` says so). Fix each one
  in the code and the model, with a test, and list it in the Log; if one is large
  enough to be its own task, say so in the Log and stop.
- The fix changes the coordinator, so the model changes in the same change, and the
  traces must still be accepted.

## Acceptance criteria

1. On the simulation, the case of `KNOWN.md` as the code can take it (a scan of 4
   files into a `Limit` whose gather has enough at the first file's rows, the
   result pipeline reading it whole; 2 nodes; the first file large, so W0's split
   of it is slow; node 1 stopped after the coordinator took both of W1's
   `SplitDone`s and before it takes W0's) gives SQLite's answer (any 15 rows of the
   table, each once). Checked by: a recovery test in `test/engines/kostka/` that
   fails on today's code with "the query is stuck" (run it before the fix, in the
   Log). (Changed in round 1; the Log says why.)
2. `MCLimit` checks `ReleasedNotNeeded`, `EnoughRows` and `Terminates` with a stop
   and passes; `MCLimitSafety` is gone (`.tla` and `.cfg`). Checked by:
   `npm run tla -- MCLimit` on the Pi.
3. `tla/KNOWN.md` lists no bug, and `KNOWN` in `tools/tla.mjs` is empty. Checked by:
   the files, and `npm run tla` passes.
4. A mutation that brings the bug back (the old `enough`) fails `MCLimit` with the
   property the bug broke. Checked by: `npm run tla -- --mutations`.
5. Every trace is still accepted. Checked by: `npm run tla -- --traces` (CI).
6. The type check and `npm test` pass; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-04)

**New wording of criterion 1** (replace it in Acceptance criteria):

1. On the simulation, the case of `KNOWN.md` as the code can take it (a scan of 4
   files into a `Limit` whose gather has enough at the first file's rows, the
   result pipeline reading it whole; 2 nodes; the first file large, so W0's split
   of it is slow; node 1 stopped after the coordinator took both of W1's
   `SplitDone`s and before it takes W0's) gives SQLite's answer (any 15 rows of the
   table, each once). Checked by: a recovery test in `test/engines/kostka/` that
   fails on today's code with "the query is stuck" (run it before the fix, in the
   Log). (Changed in round 1; the Log says why.)

Old wording: "a scan of 3 files into a `Limit` whose gather has enough at 2 files'
rows ...; the node of the third file's worker stopped after the second split's
`SplitDone` is sent and before it is taken) gives SQLite's rows."

**Why criterion 1 changed.** The 3-file case cannot happen in the simulation. In the
model, `Dispatch` is a step of its own, so the split recovery put back can stay
pending until the next `SplitDone`. In the code, `Coordinator.workerGone` calls
`dispatch` at once (coordinator.ts, end of `workerGone`), and with 3 files the
surviving worker always has room (`queueDepth` 2), so it gets the split before the
gather has enough. Shown by a scratch search on the old code: 3, 4 and 5 equal files,
2 and 3 nodes, limits 11 to 25, a stop at every step on every node, `cpu: "model"`:
no run got stuck. The bug needs the survivor to be full when the node stops, and
then a second split recovery put back, which the refill after its `SplitDone` does
not take: 4 files, the first one slow. "SQLite's rows": a Limit with no ORDER BY has
no single right answer, and SQLite's is any 15 rows; the test checks 15 rows (as
SQLite returns), none twice, all rows of the table.

**The fix chosen:** skip only splits never sent (attempt 0), in
`Coordinator.enough` and `SkipForEnough` in `KostkaProtocol.tla`. Why this one and
not "leave the outputs of skipped splits out of a reader's splits": a split with
attempt > 0 that is pending was either queued on a worker that is gone (it made no
output; running it is extra work only) or put back by `recover` (its output is
needed); running it in both cases keeps `EnoughRows` (the gather only gets more
tokens, never one twice) and lets every reader's split find its outputs, so
`Terminates` holds. The other candidate would change what the reader's split reads
after the outputs were counted: a gather that had enough could drop below enough
after a second loss, and `makeSplits` would need to know which lost outputs belong to
skipped splits; more change, and `EnoughRows` would rest on counting right twice.

**Commits:** 7e3f5e3 (`node-workers-prefetch/02-fix-limit-bug: a Limit's gather
skips only splits never sent, ...`). CI on 7e3f5e3:
https://github.com/pawojcik/kostka/actions/runs/47231120554 passed (typecheck, the
full tier in its groups, every tla configuration, `--traces`, `--mutations`).

**Criteria:**

1. `test/engines/kostka/execution.test.ts`, "a Limit runs a split recovery put
   back, even once its gather has enough". Run on the old rule (the `attempt === 0`
   condition removed from `enough`): fails with `ExecutionError: internal error: the
   query is stuck: nothing can happen` (sim.ts:389). With the fix it passes: W1's
   two splits (2, 3) run again on W0, none is skipped, 15 rows, none twice, all of
   the table. It also asserts the setup: files of 10,000/10/10/10 rows, W0's
   SplitDone not yet taken at the stop, both of W1's taken.
2. `npm run tla -- MCLimit` on the Pi: "6,036 distinct states, 1 min 2 s: every
   property holds (TypeOK, NoDuplicateResult, EnoughRows, QueuesBounded,
   WholeInputsComplete, ReleasedNotNeeded, OneOwner, ReadsAvailable, Terminates)".
   `MCLimit.cfg` already listed every property with 1 stop; `MCLimitSafety` (.tla,
   .cfg) is removed.
3. `tla/KNOWN.md` lists no bug (it says the last one was fixed, and how); `KNOWN` in
   `tools/tla.mjs` is `[]`. CI's tla jobs passed on 7e3f5e3.
4. New mutation `tla/mutations/SkipSentBefore` (MCLimit with the old
   `SkipForEnough`): `npm run tla -- --mutations SkipSentBefore EnoughTooSoon` on the
   Pi: "SkipSentBefore: 2,383 distinct states, 28 s: ReleasedNotNeeded is violated,
   as expected"; CI's `tla (--mutations)` passed (every mutation).
5. CI's `tla (--traces)` passed on 7e3f5e3.
6. Type check passes; `npm run test:changed -- main`: 277 tests, 277 passed, 48.8 s;
   `npm run build` passes; CI passed on 7e3f5e3.

**Departures:**

- `MCLimitLive` is removed too, not only `MCLimitSafety`: it was MCLimit's plan with
  no stop, only so that `Terminates` was checked on a Limit while the bug stood.
  MCLimit (1 stop at most, so its runs with no stop too) now checks every property,
  so it is redundant. `EnoughTooSoon` moved from `EXTENDS MCLimitLive` to
  `EXTENDS MCLimit` (MaxStops 1), and its copy of `SkipForEnough` has the new
  `attempt = 0` rule; it still breaks `EnoughRows` (718 states, 20 s on the Pi).
- README: the coordinator's step 6, the split state diagram, the Limit operator
  note, the model's instances, the liveness paragraph, Known bugs (none now), the
  mutations table (`SkipSentBefore`), and the list of local-tier configurations.
  The `enough` step's doc (engine.ts) and the Limit help (program.tsx) say "never
  sent". The `enough` decision's text says the pending splits sent before still run.
- No other violation showed up once the bug was gone: MCLimit passes with every
  property, and so does every other configuration on CI.

**Gotchas:**

- The default `cpu: "measured"` makes the schedule depend on real time: a scratch
  search found "stuck" runs with it that did not happen again. Search and test with
  `cpu: "model"`.
- `stopNode` after n `step()`s is not "after n events": one `step()` may record
  several events, and the stop takes effect at the time of the next thing in the
  loop. Step until a condition on `e.events` (here: both of W1's `split_done`s),
  not a count.
- To make one split slow with the cost model, CPU does not help (a few ns a row);
  `io: "slow"` and a large file of strings that do not compress do (10,000 rows of
  64 hex chars: 68 ms against 20 ms for a small file). Repeated strings compress and
  barely change the read time.
- A scenario of the model is not always one the code can take: the code's
  `workerGone` dispatches at once, where the model lets other steps come first.

### Round 1: review of 7e3f5e3 (2026-12-04)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47231120554 on 7e3f5e3:
passed (typecheck, the 3 test groups, every tla configuration, `--traces`,
`--mutations`; the log shows `MCLimit` with every property, `Terminates` included,
and `SkipSentBefore: ReleasedNotNeeded is violated, as expected`).

Checks run in the worktree: the type check passes; `npm run build` passes;
`npm run test:changed -- main`: 277 tests, 277 passed, 45.3 s.

**The changed criterion 1** holds: the 3-file case needs the survivor to be full
when the node stops, and `workerGone` dispatches at once
(`coordinator.ts`, end of `workerGone`), so the 4-file case with a slow first file
is the one the code can take. The new wording still shows the goal (a stop between
`SplitDone`s, the right rows instead of "stuck").

**The fix chosen** (skip only attempt 0) is sound: `recover` puts back only done
splits (attempt >= 1), and a split put back from a gone worker's queue has
attempt >= 1 too, so every split that may be needed still runs; running more never
breaks `EnoughRows`. The code (`coordinator.ts:501`) and the model
(`KostkaProtocol.tla:610`) have the same rule.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | the KNOWN.md case on the simulation gives SQLite's answer | Met, tested | `test/engines/kostka/execution.test.ts`: "a Limit runs a split recovery put back, even once its gather has enough". I removed `&& s.now.attempt === 0` at `coordinator.ts:501` and ran it: fails with "the query is stuck: nothing can happen"; restored, it passes. It asserts the setup (file sizes, W0's SplitDone not taken, W1's both taken), the lineage, the attempts and 15 distinct rows of the table. |
| 2 | `MCLimit` checks every property with a stop; `MCLimitSafety` gone | Met, tested | CI `tla (MCLimit)`: 6,036 states, every property holds, `Terminates` included; `MCLimit.cfg` has `MaxStops = 1`; `MCLimitSafety.tla/.cfg` deleted (and `MCLimitLive`, see the Log's departure, which holds: MCLimit now covers it). |
| 3 | `KNOWN.md` lists no bug; `KNOWN` empty | Met, tested | `tla/KNOWN.md`, `tools/tla.mjs:59` (`const KNOWN = [];`); CI's tla jobs passed. |
| 4 | the old `enough` fails `MCLimit` with the property it broke | Met, tested | `tla/mutations/SkipSentBefore.{tla,cfg}`; CI `tla (--mutations)`: "ReleasedNotNeeded is violated, as expected". It differs from `SkipForEnough` in the one marked line. |
| 5 | every trace still accepted | Met, tested | CI `tla (--traces)` passed on 7e3f5e3. |
| 6 | type check, `npm test`, CI | Met, tested | type check and `test:changed` here; CI's full tier passed. |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Coordinator.enough` (which pending splits a Limit's gather skips) | changed | ✓ (doc comment says why sent ones still run) | ✓ the rule is stated; some docs elsewhere still say "pending splits": finding 1 | through the simulation (the coordinator has no unit test file; the model checks the rule too) ✓ |
| `SkipForEnough` (model) | changed | ✓ | ✓ | `MCLimit` + `SkipSentBefore` ✓ |
| `SkipSentBefore` mutation | added | ✓ | ✓ (one line differs, marked) | CI `--mutations` ✓ |

#### Findings

1. **Should fix** (docs): places that still say a Limit's gather skips "the pending
   splits", with no "never sent":
   - **What:** `README.md:963-965` (the model's `AcceptDone` paragraph: "its pending
     splits are **skipped** (the queued ones still run)"); `tla/KostkaProtocol.tla:617`
     (`AcceptDone`'s comment: "the pipeline's pending splits are skipped");
     `tla/MCLimit.tla:5-7` (header: "P0's pending splits are skipped"; it could also
     say that a split recovery put back still runs, as the README's `MCLimit` entry
     now does); `tools/tla-traces.ts:539` (a check's text: "P…'s pending splits are
     skipped").
   - **Why:** the comments and README must match the code (`AGENTS.md`, Done);
     a reader learning the rule meets the old one there.
   - **Do:** add "never sent" (or "(attempt 0)") in each, as the rest of the diff
     does.
2. **Should fix** (docs): `README.md:1197-1198`.
   - **What:** after the edit, the line "violation; a known bug would hide it), and
     run it. When another" is short, and the paragraph is not rewrapped.
   - **Why:** `LEARNINGS.md`, "Edited paragraphs are left wrapped badly".
   - **Do:** rewrap that paragraph to the file's width.
3. **Note** (test): `npm run tla -- --traces` checks traces of the recovery test's
   queries, and none of them is a Limit with a stop, so no trace of the code
   exercises the new rule against the model. Adding this test's case to the traces
   would close that; not needed for this task's criteria.

### Round 2: answers to review 1

Commit 19e8011 (`node-workers-prefetch/02-fix-limit-bug: every description of the
Limit's skip says the pending splits never sent`). CI on 19e8011:
https://github.com/pawojcik/kostka/actions/runs/47232165075 passed.

Should-fix findings:

- **README.md "pending splits" wording:** The model's `SplitDone` paragraph now says
  "its pending splits never sent are **skipped** (the queued ones, and the pending ones
  sent before, still run)".
- **KostkaProtocol.tla, AcceptDone comment:** It now says "the pipeline's pending
  splits never sent are skipped (SkipForEnough)". The paragraph is rewrapped.
- **MCLimit.tla header:** It now says "P0's pending splits never sent are skipped …;
  a split Recover puts back then still runs".
- **tools/tla-traces.ts check text:** It now says "P<n>'s pending splits never sent
  are skipped".
- **Rewrap of README.md:1197-1198:** That paragraph is now rewrapped to the file's
  width.

Grep of the whole repo for the old rule. I searched README.md, src, tla, tools and
test for "pending split(s)", "are skipped", "skips … pending" and "gives out no":

- One more instance was fixed: the doc comment of `enough` in
  `src/engines/kostka/physical/buffer.ts`. It now says "the producer's splits never
  sent are skipped" (it said "other splits").
- These were left as they are:
  - `README.md:463` already names the exception for splits recovery put back.
  - `tla/mutations/EnoughTooSoon.tla` describes the broken rule, which is about
    skipping too soon.
  - `adr/` records history and was not edited.
  - The tutorial and the UI's state text say nothing about which splits are skipped.

Checks:

- Type check passes.
- `npm run test:changed -- main`: 286 tests, 286 passed, 45.7 s.
- CI passed on 19e8011, including tla `--traces` and `--mutations`.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 00:37 | 16 | 196k |
| 1 | review | 2026-12-04 00:53 | 3 | 75k |
| 2 | implement (fixes) | 2026-12-04 00:57 | 3 | 10k |
