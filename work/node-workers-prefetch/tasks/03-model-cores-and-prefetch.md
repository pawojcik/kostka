---
id: 03-model-cores-and-prefetch
status: approved
depends_on: [02-fix-limit-bug]
origin: planned
---

# 03: The model describes one worker per node with cores, 2 × cores splits, and prefetch

## Goal

`KostkaProtocol.tla` describes the new design before the code changes, and TLC checks
it on the local tier and on larger full-tier instances on CI, every property included.
Bugs TLC finds in the design are fixed in the design (and in the code, if today's code
has them too). Serves G1.

## Context

- Spec: "The model first", "The worker: one per node, a split per core", "The
  coordinator: 2 × cores splits per worker", "Prefetch" (its "Failures" bullet).
- Model: `tla/KostkaProtocol.tla` (`Workers`, `Dispatch`, `Run`, `Move`,
  `QueueDepth`, `QueuesBounded`), the `MC*` instances, `tla/mutations/`
  (`QueueTooDeep`), and the README's model section.
- What changes: one worker per node; a constant `Cores`; starting a split (while
  fewer than `Cores` run on the worker) and finishing it are separate steps, so two
  splits of one worker interleave; the limit is `2 × Cores` splits queued or running
  per worker, across pipelines; a read of a lost piece either fails or succeeds
  (prefetched before the stop), TLC choosing.
- `MCTwoPerNode` (2 workers per node) becomes an instance with 2 cores per worker.
- Instances: measure each new one with invariants only before shaping it. The local
  tier stays under 5 minutes per configuration on the Pi; the full tier is sized to
  the CI budget task 01 set (README's model section). Full-tier instances to add: 2
  cores, 2 stops, and a plan with a shuffle join and a `Limit` together; liveness on
  them too.
- Trace validation: the code still queues 2 splits per pipeline, so a run with more
  than one pipeline at once breaks the new per-worker limit. Until task 07, list the
  traces that are rejected for that reason in `KNOWN_TRACES` (with `KNOWN.md`
  saying why and which task removes them); every other trace must still be accepted.
  Run one TLC at a time on the Pi; leave the full tier to CI.

## Acceptance criteria

1. The model has one worker per node with `Cores`, at most `Cores` running splits and
   at most `2 × Cores` queued or running per worker across pipelines, and lets a read
   of a lost piece succeed or fail. Checked by: the review of `KostkaProtocol.tla` and
   the README's model section, which describes it.
2. The local tier has at least one instance with a 2-core worker; each local
   configuration passes in under 5 minutes on the Pi. Checked by: `npm run tla` timed
   on the Pi, in the Log.
3. The full tier has instances with 2 cores, with 2 stops, and with a shuffle join and
   a `Limit` in one plan; each checks every property, `Terminates` included, and
   passes within the CI budget. Checked by: the tla jobs' times on CI, in the Log.
4. A new mutation that lets a third split start on a 2-core worker fails with the
   property it names, `QueueTooDeep` fails with `QueuesBounded` under the new limit,
   and every other mutation still fails with its property. Checked by:
   `npm run tla -- --mutations`.
5. `KNOWN.md` and `KNOWN` list no bug in the model checks; `KNOWN_TRACES` lists only
   traces rejected by the per-pipeline queue (each named, with the step), and every
   other trace is accepted. Checked by: `npm run tla -- --traces` (CI), in the Log.
6. Each bug TLC found in the design, if any, is described in the Log and fixed; one
   that today's code has too is fixed in the code with a test. Checked by: the review.
7. The type check passes; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-04)

**Commits:** a8749ef..b552b9c (a8749ef, bb2af77, 5c4388a, eac16ec, b552b9c). CI run of the last commit: https://github.com/pawojcik/kostka/actions/runs/47244389511 (see the end).

**Assumptions checked.**

- `tla/KostkaProtocol.tla` had `Workers` and `NodeOf` (several workers per node, the
  `MidStop`/`Deciding` rule for a stopped node's several `WorkerGone`s), a queue per
  worker and pipeline, `QueuesBounded` per pipeline, and `Run(w, p)` as one step. True.
- Trace validation ran with `workersPerNode: 2` (`WORKERS_PER_NODE` in
  `tools/tla-traces.ts`). With one worker per node in the model, the traces now run with
  the default (one worker per node) and the trace cfg sets `Cores = 1` (the code's worker
  runs one split at a time). `planDefinitions` refuses a trace whose worker and node
  differ.
- The task expected only `KNOWN_TRACES`; it did not foresee that both bad traces were
  on a `shuffle_join` run (stop 36) that the model now rejects earlier, at its first
  re-dispatch (the per-pipeline queue). See "Departures".

**Design (KostkaProtocol.tla).**

- `Workers` only (no `NodeOf`): worker w is node w; `StopNode(n)` stops worker n and
  sends one `WorkerGone`. With one worker per node, `MidStop` could never hold while a
  `WorkerGone` waits, so `MidStop`/`Deciding` are gone (Dispatch and Move use `Idle`),
  and `SendSplit` no longer has the "worker down, not queued" case; `ReadsAvailable`
  checks the places on every send.
- Constants `Cores` and `QueueDepth` (`ASSUME QueueDepth >= Cores`; the instances set
  2 × Cores, except `OldAttempt`, below). `queue[w]` is one sequence per worker of
  entries `[split, attempt, pipeline, refs, whole, running, fetched]`.
- `Start(w)`: fewer than `Cores` running, the oldest waiting entry starts.
  `Finish(w, j)`: any running entry ends (so two splits of a worker interleave); it is
  the old `Run`, reading through `Have(e, r)`: the holder's store if the holder is up,
  else the entry's prefetched copy. `RunFails(w, j)` on a running entry.
- `Dispatch`: room is `Cardinality(QueuedOn(w)) < QueueDepth`, of every pipeline.
  `Move` checks the same room (the coordinator's `fill` checks room before `move`).
- Prefetch: `StopNode(n)` picks any subset of `Prefetchable(n)` (the pieces on n that
  a split queued or running on another worker reads, `Reads(v, e)`, taken from n's
  store at the stop, so a piece of a released buffer can't be prefetched) and puts the
  copies in those entries' `fetched`. A read of a lost piece then fails (no copy) or
  succeeds (copy), TLC trying both. Shown reached: a scratch invariant "no running
  split holds a prefetched copy of a piece of a stopped node" on `MCShuffleJoinLive`
  is violated after 8,697 states.
- `QueuesBounded` is per worker across pipelines; new `CoresBounded` (running ≤
  Cores), in every configuration and in the traces' invariants.

**Instances and times.** Local tier on the Pi (one TLC at a time):

| configuration | cores | distinct states | time on the Pi |
|---|---|---|---|
| MCScan | 1 | 116,228 | 3 min 46 s |
| MCScanErrors | 1 | 6,196 | 40 s |
| MCShuffleJoin (safety) | 1 | 83,845 | 2 min 39 s |
| MCShuffleJoinLive | 1 | 27,753 | 3 min 47 s |
| MCBroadcast | 1 | 2,682 | 50 s |
| MCLimit | 1 | 8,910 | 1 min 13 s |
| MCTwoCores (new, was MCTwoPerNode) | 2 | 7,233 | 1 min 14 s |

`MCTwoCores` is `MCShuffleJoin` with one probe file on 2 workers of 2 cores
(`QueueDepth` 4), every property with `Terminates`; with symmetry it had 3,619 states,
small enough to drop symmetry and check liveness.

Full tier (CI, every property, `Terminates` included):

| configuration | what | distinct states | time on CI | peak memory |
|---|---|---|---|---|
| MCShuffleJoinCores | MCShuffleJoin, 2 cores, QueueDepth 4, 1 stop | 196,665 | 3 min 30 s | 1.9 GB |
| MCTwoStops | MCBroadcast's plan, 3 workers, 2 stops | 182,858 | 47 s | 1.9 GB |
| MCJoinLimit | scan → Limit's gather (Enough 1) → Limit shuffles into a shuffle join, 1 stop | 121,637 | 4 min 6 s | 1.7 GB |

(CI run 47242185471 on 5c4388a, the same model as the last commit; the budget is 15
min. Each configuration's comment says its CI time.) The local configurations on CI
took 15 s to 3 min 30 s per job (MCBroadcast and MCTwoCores the slowest, with setup).

**Mutations.** `QueueTooDeep` now checks room `< QueueDepth + 1` across pipelines and
fails with `QueuesBounded`. New `StartTooMany` (MCScan with 2 cores, `QueueDepth` 4,
`Start` with `< Cores + 1`) fails with `CoresBounded`. `OldAttempt`: `QueuesBounded`
broke first with `QueueDepth` 3 and 4 (the forgotten split plus the result's splits,
now counted together); with 6, one per split the plan can have, it fails with
`NoDuplicateResult` (130,961 states, 4 min 23 s on the Pi). `npm run tla -- --mutations` on the Pi: "every mutation (11) broke the property it names", 10.5 min in all (OldAttempt 4 min 44 s); on CI the job passed in under a minute.

**Traces.** CI's first run (commit a8749ef) rejected 38 runs and both bad traces, every
one at an `AddSplits ... runs again` record with the model having the split pending,
not blocked, its worker up and `queued |-> 2`: the code's per-pipeline queue
(checked with `sort | uniq -c` over the "the model had" lines: all 40 identical in
shape). They are in `KNOWN_TRACES` with the record (24 `shuffle_join`, 13
`broadcast_limit`, 1 `count`), and `tla.mjs` now checks a known run is rejected at
that record (`rec`), not just rejected. With `TracePrefetchable` and the bad traces moved, CI run 47242185471's `tla (--traces)`: "58 runs of 4 queries and 2 bad traces checked in 1 min 6 s", every known run "known: ..." at its record, all other runs accepted, `Bad_dispatch_lost` rejected at record 42 and `Bad_old_attempt` at record 12, as their fixtures name.

**Departures from the spec / task.**

- Bad traces moved to runs of `count` (`old-attempt`: stop 6 node 0, at record 12;
  `dispatch-lost`: stop 32 node 0, at record 42, a stop `runTraces` does not make).
  A scratch search over every stop of count, a group-by and broadcast_limit found
  `dispatch-lost`'s edit applies only to runs whose re-dispatch the model now rejects
  first, except count at stop 32. `tla.mjs` makes a fixture's run itself when the
  queries' runs don't include it (`runOnce` exported); the fixture must still name a
  query of `TRACE_QUERIES`.
- `TracePrefetchable(n) == {}` replaces `Prefetchable` in the trace cfg: the code does
  not prefetch yet, and the choices made each stopped trace be followed once per
  choice (131k states for a module on CI).
- `MCTwoStops` was first `MCShuffleJoinLive`'s plan on 3 workers with 2 stops: still
  running after 25 min on CI; now `MCBroadcast`'s plan on 3 workers, 2 stops (182,858
  states with invariants only, 3 min 50 s on the Pi).

**Criteria.**

1. Model: one worker per node, `Cores`, `Start`/`Finish`, `QueueDepth` per worker
   across pipelines, prefetch at a stop (README's model section: "The design it
   describes", the state, `Start`, `Finish`, `StopNode`, `QueuesBounded`,
   `CoresBounded`).
2. Local tier has `MCTwoCores` (2 cores); every local configuration under 5 min on the
   Pi (table above; the slowest `MCShuffleJoinLive` 3 min 47 s, `MCScan` 3 min 46 s).
3. Full tier: `MCShuffleJoinCores` (2 cores), `MCTwoStops` (2 stops), `MCJoinLimit`
   (shuffle join and Limit), each every property with `Terminates`; times above.
4. `npm run tla -- --mutations`: every mutation breaks its property (above).
5. `KNOWN.md` and `KNOWN` list no model bug; `KNOWN_TRACES` lists only the 38 runs
   rejected for the per-pipeline queue, each with its record; every other trace and
   both bad traces pass (CI's `tla (--traces)`).
6. TLC found no bug in the design: every configuration passed on the first run. What
   it did find were instances to reshape (`OldAttempt`'s `QueueDepth`) and the code's
   per-pipeline queue in the traces (expected, task 05/07).
7. Type check passes; CI CI run 47244389511 on b552b9c (the last commit): passed, every job.

**Gotchas.**

- `/tmp` is a 454 MB tmpfs, nearly full with other sessions' scratchpad files (java,
  states): TLC with `-metadir` in the scratchpad failed "when writing the disk". Put
  TLC's states under the worktree's `.cache/` instead.
- The scratchpad had a stale `KostkaProtocol.tla` from an earlier session; TLC's
  module search picks a module in the spec's own folder first, so a probe there
  parsed the old model. Use a fresh folder.
- GitHub's jobs API returned 502 for a whole run for half an hour (`gh run view`
  failed); `gh api .../actions/jobs/<id>/logs` with an id from an earlier listing
  still worked.
- Liveness on the Pi: `MCShuffleJoinLive` takes 3 min 47 s for 27,753 states (the
  `Terminates` check dominates); a local instance with liveness should stay well under
  ~30k states.

### Round 1: review of a8749ef..b552b9c (2026-12-04)

**Verdict:** Changes needed (0 blocking; finding 1 needs a new mutation)

**CI:** https://github.com/pawojcik/kostka/actions/runs/47244389511 on b552b9c: passed
(every job, the 3 full-tier tla jobs and `--traces`, `--mutations` included).

Checked here: the type check passes, `npm run build` passes, `npm run test:changed --
main` passes (37 tests). `npm run tla -- MCTwoCores` on the Pi: 7,233 states, 1 min
9 s, every property with `Terminates`. A scratch invariant "no running split holds a
prefetched copy" on `MCTwoCores` is violated after 1,224 states, so the prefetch
branch of `StopNode` is reached on a local instance.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | one worker per node, `Cores`, ≤ Cores running, ≤ 2 × Cores across pipelines, a lost read succeeds or fails | Met, tested | `tla/KostkaProtocol.tla`: `Workers` only, `Start`/`Finish`, `QueuedOn(w)` in `Dispatch` and `Move`, `Prefetchable` and `Have`; `QueuesBounded`, `CoresBounded`; README's model section ("The design it describes", state, steps, properties). TLC on every instance |
| 2 | a local 2-core instance; each local cfg < 5 min on the Pi | Met, tested | `MCTwoCores` (Cores 2, QueueDepth 4); Pi times in the Log (slowest 3 min 47 s); `MCTwoCores` rerun here in 1 min 9 s |
| 3 | full tier: 2 cores, 2 stops, shuffle join + Limit; every property with `Terminates`; within budget | Met, tested | `MCShuffleJoinCores`, `MCTwoStops`, `MCJoinLimit` (each `\* Tier: full`, `Terminates` in PROPERTIES); CI run 47244389511: 2 min 16 s, 1 min 9 s and 5 min 28 s job times, under the 15 min budget; the job log of `MCJoinLimit` lists every property |
| 4 | `StartTooMany` fails with its property; `QueueTooDeep` with `QueuesBounded`; every other mutation too | Met, tested | CI's `tla (--mutations)`: "every mutation (11) broke the property it names". But see finding 1: no mutation breaks the across-pipelines count |
| 5 | `KNOWN.md`/`KNOWN` list no model bug; `KNOWN_TRACES` only per-pipeline-queue runs, each with its record; every other trace accepted | Met, tested | `tools/tla.mjs` `KNOWN_TRACES` (38 entries with `rec`), the new check that a known run is rejected at that record; `tla/KNOWN.md`'s new section; CI's `tla (--traces)` passed |
| 6 | each design bug TLC found described and fixed | Met | the Log says TLC found none (only instances to reshape, and the known traces) |
| 7 | type check; CI on the last commit | Met, tested | type check here; CI run above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Cores`, `QueueDepth` (per worker, all pipelines) | changed | ✓ | ✓ (`ASSUME QueueDepth >= Cores`) | `CoresBounded`, `QueuesBounded`; the across-pipelines part only by trace rejections: finding 1 |
| queue entry (`running`, `fetched`, `pipeline`) | changed | ✓ | ✓ (`Entries`, `TypeOK`) | TLC |
| `Start(w)`, `Finish(w, j)`, `RunFails(w, j)` | added / changed | ✓ | ✓ | `CoresBounded` + `StartTooMany`; trace validation |
| `Prefetchable`, `Have`, `Reads` | added | ✓ | ✓ (released buffer can't be copied: taken from `store[n]`) | TLC; branch reached (scratch invariant above) |
| `TracePrefetchable`, the `start` model step | added | ✓ | ✓ | `test/tools/tla-traces.test.ts` (a Start right before each Run, and cfg lines) |
| `KNOWN_TRACES` with `rec` | changed | ✓ | ✓ | on CI only: finding 5 |

#### Findings

1. **Should fix** (test): `tla/mutations/QueueTooDeep.tla:12`, `tla/mutations/QueueTooDeep.cfg`
   - **What:** the task's main change to the coordinator's limit is that it counts
     splits **across pipelines**. No mutation shows a property catches a coordinator
     that still counts per pipeline. `QueueTooDeep` runs on `MCScan`, whose two
     pipelines never run at once (P1 depends on P0), so it only checks "+1", which
     the old model already checked.
   - **Why:** AGENTS.md, Code and tests: "break the rule in a scratch copy and see the
     check fail for that reason". I did it: `Dispatch` with
     `Cardinality(QueuedOf(p, w)) < QueueDepth` on `MCShuffleJoin` (safety cfg)
     breaks `QueuesBounded` after 104 distinct states, in 7 s on the Pi. So the
     property holds up, but nothing in the repo keeps it so.
   - **Do:** add a mutation `QueuePerPipeline` (`.tla` extending `MCShuffleJoin`, its
     `Dispatch` copy with the one line above marked `\* was: Cardinality(QueuedOn(w))
     < QueueDepth`; `.cfg` as `MCShuffleJoin.cfg` with `Dispatch <-
     QueuePerPipelineDispatch` and `\* Expect: QueuesBounded`). Add its row to the
     README's mutation table ("a worker's splits are counted per pipeline, as the
     code does today"), and update the mutation count if a text names it.
2. **Should fix** (docs): `README.md:1285` and `tools/tla-traces.ts:13`
   - **What:** two edited lines are left overlong (98 and 120 characters): "the
     code is `s + 1` in the model), and any other decision of the coordinator is a
     `Receive` of the" and "Start, then a Finish (a "run" step); a node stopped is
     ...".
   - **Why:** LEARNINGS.md, "Edited paragraphs are left wrapped badly".
   - **Do:** rewrap both paragraphs to the file's width.
3. **Should fix** (docs): `README.md:1134-1137`, `tla/MCJoinLimit.cfg:5`
   - **What:** they give `MCJoinLimit`'s CI time as 4 min 6 s; on the last commit's
     run its TLC took 5 min 15 s (job 5 min 28 s). Runner speed varies.
   - **Do:** say "about 4 to 5 minutes" (and the same in the cfg), so the text stays
     true from run to run.
4. **Note** (test): `tools/tla.mjs:381`
   - A known run passes when the model rejects it at the named record, for any
     reason. All 38 today are rejected at an `AddSplits ... runs again` with
     `queued |-> 2` (the Log checked it once by hand). If you want the check to
     hold by itself, also match the `Why` of the rejection (`queued` equal to the
     trace's `QueueDepth`). Optional; task 07 removes the list anyway.
5. **Note** (test): `tools/tla.mjs:358-368`, `tools/tla.mjs:393-400`
   - The branch "known, but rejected at another record" (fails the run) and a bad
     trace's own run (`runOnce`) are exercised only on CI's `--traces` job, and the
     failing branch never runs there. `tla.mjs` is a script with no unit tests, so
     this is acceptable; a scratch edit of one `rec` would show the branch fails.

### Round 2: answer to the review (2026-12-04)

1. Fixed. New mutation `tla/mutations/QueuePerPipeline.tla`/`.cfg`: it extends
   `MCShuffleJoin`, and its `Dispatch` copy counts the worker's splits of the split's
   own pipeline (`Cardinality(QueuedOf(p, w)) < QueueDepth`). The changed line is
   marked. Its `.cfg` is `MCShuffleJoin.cfg` plus `Dispatch <- QueuePerPipelineDispatch`
   and `\* Expect: QueuesBounded`. `npm run tla -- --mutations QueuePerPipeline` on the
   Pi: "87 distinct states, 8 s: QueuesBounded is violated, as expected". The README's
   mutation table has its row. No text names the mutation count (tla.mjs counts them).
2. Fixed. README's trace paragraph ("the code is `s + 1` ...") and the `modelSteps`
   comment in `tools/tla-traces.ts` are rewrapped. Also wrapped: the two longest TLA+
   lines this task added, using LETs: `StopNode`'s prefetch in `KostkaProtocol.tla`,
   the same in `OldAttempt.tla`'s copy, and `Why` in `KostkaTrace.tla`. Most of what
   `git diff main | grep '^+' | awk 'length > 91'` still prints is table rows and code
   lines in files where main already has many such lines: 70 in `tools/tla-traces.ts`
   and 37 in `KostkaProtocol.tla`. There is no prose or comment line among them.
3. Fixed. Full-tier times are now ranges over CI runs 47242185471 and 47244389511,
   in the README and in each `.cfg`:
   - `MCShuffleJoinCores`: 2 to 3.5 minutes.
   - `MCTwoStops`: 47 s to 1 min.
   - `MCJoinLimit`: 4 to 5.5 minutes, 1.5 to 1.7 GB.

   The README's time for the mutations on the Pi is now a range too: "10 to 12
   minutes (about half of it OldAttempt), and under a minute on CI".
4. Not done (optional). Task 07 removes the list.
5. Noted. A scratch edit of one `rec` would show that the branch fails. Not run
   here, to keep TLC and the Pi free for the checks above.

Checks after the change (Pi):
- `MCTwoCores`: 7,233 states in 1 min 11 s, every property.
- `--mutations OldAttempt QueuePerPipeline QueueTooDeep`: each broke its property (OldAttempt 118,351 states in 3 min 42 s, NoDuplicateResult; QueuePerPipeline 94 states in 9 s and QueueTooDeep 51 states in 7 s, both QueuesBounded).
- Type check: passes.
- `npm run test:changed -- main`: 37 of 37 pass.
- CI: https://github.com/pawojcik/kostka/actions/runs/47247306870 on e7e9beb passed every job. In `tla (--mutations)`, "every mutation (12) broke the property it names", and QueuePerPipeline reached QueuesBounded after 77 states. `tla (--traces)` passed with the reworded `Why`.

### Round 2: review of b552b9c..e7e9beb (2026-12-04)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47247306870 on e7e9beb: passed
(every job: the type check, the tests, each tla configuration of both tiers,
`--mutations` and `--traces`).

Checked here: the type check passes; `npm run test:changed -- main`: 37 of 37 pass.
`QueuePerPipelineDispatch` is `Dispatch` (`tla/KostkaProtocol.tla:470-479`) with only
the room line changed, and `QueuePerPipeline.cfg` is `MCShuffleJoin.cfg` plus the
`Dispatch` replacement and its `Expect` line, so the mutation breaks exactly the
across-pipelines count. The changes since round 1 touch nothing else that round 1
approved: the `LET`s in `StopNode`, `OldAttempt`'s copy and `Why` are rewrites with the
same meaning, and CI's model, mutation and trace jobs pass on them.

#### Acceptance criteria

No change since round 1: criteria 1 to 7 are met, as round 1 found. Criterion 4 now
also has `QueuePerPipeline` (CI's `tla (--mutations)`: 12 mutations, each broke its
property), and criterion 7 holds on the last commit (run above).

#### Earlier findings

1. Resolved. `tla/mutations/QueuePerPipeline.tla`/`.cfg`, and its row in the README's
   mutation table.
2. Partly resolved. The overlong lines moved instead of going away (finding 6).
3. Resolved. The times are ranges in the README and in each full-tier `.cfg`.
4. Not done; it was optional.
5. Noted; it was a note.

#### Findings

6. **Should fix** (docs): `README.md:1291` and `tools/tla-traces.ts:16`
   - **What:** the rewrap left one overlong line in each paragraph: README line 1291
     ("followed by a check that it did what the code did: the split is queued on that
     worker with that attempt, the pieces") is 115 characters, and `tla-traces.ts` line
     16 ("pipeline or the query done is a check ... also checks the partition owners.")
     is 124. The rest of those paragraphs is wrapped at about 85.
   - **Why:** LEARNINGS.md, "Edited paragraphs are left wrapped badly": rewrap the
     whole paragraph, not only the line that was long.
   - **Do:** rewrap each whole paragraph (README's "Each record of a run's trace
     becomes ..." and the `modelSteps` bullet) to the file's width, then check with
     `awk 'length > 88' README.md tools/tla-traces.ts` on those line ranges.

### Round 3: answer to the round 2 review (2026-12-04)

- The README's trace paragraph ("Each record of a run's trace becomes ...") and the
  `modelSteps` comment in `tools/tla-traces.ts` are rewrapped whole, to the file's
  width. `awk 'length > 91 {print FILENAME": "FNR": "length}' README.md
  tools/tla-traces.ts` prints no line of either. Every line it still prints is a table
  row, a code line, or a line this task did not touch.
- Commit 240e936. CI: https://github.com/pawojcik/kostka/actions/runs/47248260995: passed.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 01:00 | 14 (+ ~85 paused at the usage limit) | 72k after resume (before: not reported) |
| 1 | review | 2026-12-04 02:40 | 5 | 123k |
| 2 | implement | 2026-12-04 02:44 | 14 | 35k |
| 2 | review | 2026-12-04 02:58 | 1 | 64k |
| 3 | implement (fixes) | 2026-12-04 03:00 | 4 | 10k |
