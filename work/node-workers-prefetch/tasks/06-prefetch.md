---
id: 06-prefetch
status: approved
depends_on: [05-queue-limit-per-worker]
origin: planned
---

# 06: A worker prefetches its next splits' input while its running splits compute

## Goal

A queued split's input (a data file's rows, or pieces from other nodes) is read while
other splits run: into memory if there is room, else to the node's disk; it spills
first when memory is needed, and a prefetch never fails the query. A split that
starts pays only the IO that is left. Serves G4.

## Context

- Spec: "Prefetch" (all of it), "Failures and limits", "Workbench and docs".
- Code: `worker/worker.ts` (what a split reads when it opens: files, pieces, build
  sides read whole, the cache), `worker/memory.ts` (`hold`, `makeRoom`, a new
  `HoldKind` `prefetch` that spills before pieces, and a hold that may be refused
  instead of throwing `OutOfDiskError`), `physical/context.ts` (`HoldKind`),
  `unit-context.ts` and `sim.ts` (how a unit's segments and the node's network,
  storage and disk are charged; a new segment kind `prefetch` on the worker's
  timeline), `src/execution/engine.ts` (`SegmentKind`), the kostka views.
- Read first how a unit's IO is timed and how the node's resources are shared
  between threads; say in the Log how prefetch IO is scheduled (it overlaps a running
  split's CPU, and contends with other IO on the node), before writing it.
- Failures: a prefetched piece whose node stops stays usable; a piece not yet
  prefetched fails the split with `SplitFailed` lost. Prefetched blocks are freed when
  the split ends, fails, or goes back to pending.
- The model (task 03) already allows both outcomes of a read after a stop.
- Times change: the golden fixture is recorded again after checking only times
  changed.
- The workbench: the Workers view shows each queued split's prefetch (reading, in
  memory, on disk, dropped), and the timeline shows prefetch segments. Check in
  headless Chromium.
- `README.md`: the worker, the memory manager, the timeline's segment kinds.

## Acceptance criteria

1. With the cost model, on 2 nodes, a queued split's prefetch segment overlaps in time
   with another split's CPU on the same worker, and the split, when it starts, has no
   storage or network read for its prefetched input. Checked by: a test on the
   timeline in `test/engines/kostka/execution.test.ts`.
2. With memory too small for the next split's input, its prefetch goes to the node's
   disk and the split reads it from there (a disk read segment); with disk too small
   too, the prefetch is dropped and the split reads its input when it starts. Both give
   the same rows. Checked by: tests in `test/engines/kostka/worker/`.
3. A running split's state that needs memory pushes prefetched blocks to disk before
   pieces. Checked by: a unit test of `WorkerMemory`.
4. A piece prefetched before its node stops lets its split finish; a piece not yet
   prefetched fails it with `SplitFailed` lost and it runs again. Both give the same
   rows. Checked by: recovery tests in `test/engines/kostka/`.
5. Every `sql-vs-sqlite` configuration and the recovery tests give SQLite's rows.
   Checked by: the full tier on CI.
6. The Workers view and the timeline show prefetch; checked in headless Chromium, in
   the Log.
7. The type check and `npm test` pass; CI passed on the last commit, `npm run tla`
   included.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-04)

Commit `f15dce3` (one commit). CI on it passed, with every tla job, `--traces`
included: https://github.com/pawojcik/kostka/actions/runs/47291990463

**How prefetch IO is scheduled.** Each node gets one more thread, the worker's
prefetch lane (`cluster.thread(n.id)` made after the core threads, so its id is
`cores`). `sim.ts` offers a prefetch as a runnable after the splits, so a split that
can start now wins the tie. A prefetch is offered only while `toPrefetch(work)` is
not empty, and that set only shrinks over time. The worker picks the oldest queued
split not prefetched yet (`WorkerNode.nextPrefetch`). The prefetch reads that split's
data file bytes and the pieces it reads that are on other nodes. It skips a build
side's pieces when the hash table is already cached (`ExecContext.cache` now takes
the `partition`, so the worker can tell). A local piece costs no network, so it is
skipped. The prefetch runs in a `PrefetchRun` (`unit-context.ts`). It books storage,
network and disk like a split, but no CPU, so it overlaps the cores' CPU and takes
turns with running splits on the network and the disk. It ends with
`Unit.endAhead()`: it counts in the node's time, not in its runs. A prefetch makes
no step: the nodes it touched are added to the next recorded step.

**Memory.** `WorkerMemory` has a new held kind, "prefetch".
`wherePrefetch` answers memory (room without spilling anything), else disk, else
dropped. `holdPrefetch` never throws for want of room. `makeRoom` moves prefetched
blocks to disk first (it drops them if the disk is full), and only then spills
pieces. A piece that must go to a full disk first drops the prefetched blocks there.

**Split side.** A split reads a prefetched file or piece from the copy. From memory
the read is free; from disk it is a spill_read. If the part is still being read, the
split waits until it is ready (`wait:prefetch`, a new wait kind in
`core/time.ts`). A copy of a piece whose node stopped before the copy's `readAt`
throws PieceLostError, so the split fails lost as before. A split's prefetched
blocks are released when it closes.

**Departures from the spec's design.**
- A prefetch is a unit on a lane of its own, with the usual IO segment kinds. There
  is no "prefetch" segment kind on the split's lane.
- New wait kind `wait:prefetch`.
- A prefetch makes no step (no rows, no message).
- `ExecContext.cache` gains `partition`.

**Golden fixture.** Recorded again (`test/fixtures/golden-kostka.json`). Main's code
matched the old fixture in all 162 cases. Of the 162, 113 digests changed. With the
numbers masked:
- 148 cases are identical;
- 9 differ only in the order of steps;
- 1 has a different step count ("select u.name, sum(o.amount) … i.weight > 2",
  4 nodes × 1 core: 214 → 209);
- a few step texts changed because scheduling changed (a partition moved instead of
  going to its owner, the rows of a piece, a plural);
- 3 differ only in float rounding of the result rows.
The `golden.test.ts` header says so.

**Criteria.**
1. `test/engines/kostka/execution.test.ts`, "execution: a worker prefetches its next
   splits' input". On a join over 2 nodes it checks:
   - a prefetch's IO overlaps another split's CPU on the same worker;
   - non-root splits whose input was prefetched have storage and network time 0;
   - both file and buffer splits were prefetched;
   - splits that were not prefetched still read storage;
   - early starts waited `wait:prefetch`;
   - no prefetched block is held at the end.
2. `test/engines/kostka/worker/prefetch.test.ts`:
   - Domain tests with a fake context: memory too small sends the prefetch to disk;
     memory and disk too small drop it.
   - Sim tests on `select sum(v), count(*) from f`: memory 0.0005 MB gives a
     spill_write in the prefetch and a spill_read in the splits. Memory and disk
     0.0005 MB give empty prefetches, splits that read storage, and `dropped` in the
     Workers state.
   - Both give SQLite's rows.
3. `test/engines/kostka/worker/memory.test.ts`, "prefetched blocks": state pushes
   prefetched blocks to disk before pieces, and four more contract tests.
4. `execution.test.ts`, "a piece prefetched, or not, before its node stops":
   - a copy read before the stop: the split finishes;
   - not prefetched: the split fails lost and runs again;
   - a copy still being read at the stop: the split fails lost.
   All give the same rows.
5. CI's full tier passed (run above).
6. Checked in headless Chromium on the users/orders sample, "revenue per city",
   2 nodes × 1 core, split size 256:
   - The timeline shows the lanes `W0 · prefetch` and `W1 · prefetch`, with 3
     lighter, dashed prefetch rectangles. One is titled "prefetch on W0 for split 2
     of P1 (data-000000-e7c0cbad.parquet): its input read ahead, while other splits
     ran 50 ms → 61 ms".
   - Stepping back through the history, W0's queued line reads, in order: "P1 split
     2 (not prefetched yet)" → "(prefetched: 68.6 KB in memory)", and "P2 split 7
     (prefetching, until 629 ms)" → "(prefetched: 204 B in memory)".
   - The legend lists "prefetched input".
   - On 2 cores the same query queues nothing, so the prefetch lanes stay empty.
7. Type check clean; `npm test` passed locally (437 tests, 52 s); CI passed.

Also checked: a probe ran every sql-vs-sqlite query with small memory and disk. All
results were right, and some runs had prefetches spill.

Mutations, each failing a test, then restored:
- the runnable order (prefetch before splits);
- release at close;
- the prefetch wait;
- the stopped-node check;
- skipping local pieces;
- the cache skip;
- skipping when there is no room;
- the `makeRoom` order;
- the rule that a prefetch pushes nothing out;
- the drop when the disk is full;
- using the copy.

Docs updated:
- `README.md`: a Prefetch bullet in the domain, the memory manager, threads and wait
  kinds, the Workers view, the model's "design it describes" paragraph, the layout
  and the golden note;
- the tutorial's timeline step;
- header comments.

`tla/KostkaTrace.tla` still has `TracePrefetchable(n) == {}`; only its comment was
reworded. Saying which reads a prefetch served is task 07's job. With these runs no
trace has a split that succeeds from a copy after its node stopped: `--traces`
passed.

**Gotchas.**
- `test/execution/metrics.test.ts`: the local stop for kostka had to move from step 2
  to step 3. After step 2, no work was booked past the stop any more, because the
  prefetch had changed the times.
- Tests that count a node's threads or find "the split units" must filter out
  `u.prefetch`: there is one more thread per node.
- `test/architecture.test.ts` rejects engine words like "split" in `cluster/`
  comments.
- In the CDP script, `const` in one `Runtime.evaluate` stays declared for the next
  one. Wrap each snippet in an IIFE.

### Round 1: review of f15dce3 (2026-12-04)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47291990463 on
`f15dce3d1b253f3567c00adc167149ca9822b07e`: passed.

Checks run in the worktree: the type check is clean, `npm run build` passes, and
`npm run test:changed -- main` passed (370 tests). Mutation: with the stopped-node
check in `RunContext.fetch` removed, "a copy still being read when its node stopped
was never read" fails, as it should.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | prefetch overlaps another split's CPU; a prefetched split reads no storage or network | Met, tested | `test/engines/kostka/execution.test.ts`: "on 2 nodes, a queued split's prefetch overlaps another split's CPU on its worker, …" (the root's splits are left out: finding 3) |
| 2 | short memory: to disk, then a spill read; short disk too: dropped; same rows | Met, tested | `test/engines/kostka/worker/prefetch.test.ts`: "memory too small …", "disk too small as well …", and the fake-port test "with no room in memory it goes to disk; …" |
| 3 | state pushes prefetched blocks to disk before pieces | Met, tested | `test/engines/kostka/worker/memory.test.ts`: "a running split's state that needs memory pushes prefetched blocks to disk before pieces, …" |
| 4 | a copy read before the stop finishes; not prefetched fails lost and runs again; same rows | Met, tested | `execution.test.ts`, "a piece prefetched, or not, before its node stops": three tests; the mutation above fails the third |
| 5 | every sql-vs-sqlite configuration and the recovery tests | Met, tested | the full tier on CI, run above |
| 6 | the Workers view and the timeline show prefetch | Met, not tested | the implementor's headless Chromium check, in the Log; I did not run it again. The state behind the view is tested (`prefetchState`, `dropped` in the Workers state), except `reading`: finding 1 |
| 7 | type check, `npm test`, CI with tla | Met | the type check and CI above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `WorkerMemory` (`prefetch` kind, `wherePrefetch`, `holdPrefetch`, `dropped`) | changed | ✓ header and invariants updated | ✓ never throws for want of room; the order of `makeRoom` is stated | ✓ five tests |
| `WorkerNode.nextPrefetch` / `prefetch`, `Prefetch`, `Prefetched` | added | ✓ "Prefetch" paragraph in the header | ✓ asserts it prefetches a queued split, and once | ✓ fake-port tests |
| `PrefetchContext` (port) | added | ✓ | ✓ | through the fake ports |
| `UnitOutcome`, `Unit.endAhead` (cluster) | added | ✓ | ✓ | ✓ `test/cluster/node.test.ts` |
| `wait:prefetch` | added | ✓ | ✓ | ✓ |
| `ExecContext.cache(…, partition, …)` | changed | ✓ | ✓ asserts a cached key's buffer and partition | ✓ "a build side whose hash table is in the cache …" |

The departure from the spec (a prefetch is a unit on a lane of its own, with the usual
IO segment kinds, not a `prefetch` segment kind on the split's lane) is explained in
the Log and serves the goal better: the overlap with the cores' CPU shows as two
lanes. The orchestrator should record it in the spec's "Changes during execution".

#### Findings

1. **Should fix**: `src/engines/kostka/sim.ts:601`
   - **What:** the Workers state's `reading` flag (a queued split's prefetch still
     being read at the step shown) is computed here, and no test checks it.
   - **Why:** all new functionality is tested; the view's "prefetching, until …"
     text depends on it.
   - **Do:** in an existing sim test (for example the criterion 1 test in
     `execution.test.ts`), assert that some step shows a queued split with
     `prefetch.reading === true`, and that the same split at a step after the
     prefetch's end shows `reading === false`.
2. **Note**: `src/engines/kostka/worker/worker.ts:574`
   - **What:** a split's prefetched blocks stay held until it ends, even after it read
     them at open. Its own state can then push them to disk, and the split pays a
     spill write for input it has already used.
   - **Why:** this matches the spec's words ("freed when the split ends"), but it
     makes some times look worse than they should.
   - **Do:** nothing now; a later change could release a block once its split has
     read it.
3. **Note**: `test/engines/kostka/execution.test.ts:348`
   - **What:** the criterion 1 test leaves the root pipeline's splits out of "reads
     no storage or network", because they send their rows to the coordinator.
   - **Do:** optional: check the root's prefetched splits too, with `storage === 0`
     only.
4. **Note**: `src/engines/kostka/worker/memory.ts:272`
   - **What:** a piece too big for the disk drops every prefetched block on the disk
     first, and then throws `OutOfDiskError` anyway. The test at
     `test/engines/kostka/worker/memory.test.ts:245` says "even with every prefetch
     dropped".
   - **Do:** nothing needed; the query fails either way.
5. **Note**: `tla/KostkaTrace.tla:75`
   - **What:** `TracePrefetchable(n) == {}`: a trace in which a split finishes from a
     copy after its piece's node stopped would be rejected. No current trace has one
     (`--traces` passed on CI).
   - **Do:** nothing in this task; the Log says task 07 makes the traces say which
     reads a prefetch served.

### Round 2: answers to review 1

Commit `3a8195d`. CI run: https://github.com/pawojcik/kostka/actions/runs/47294281660

1. **Should fix, done.** `test/engines/kostka/worker/prefetch.test.ts` has a new
   describe, "the Workers state shows a queued split's prefetch". It looks at every
   step except process steps, whose `ms` is the split's end and not the time the
   step is shown at. At each one, `reading` must equal `end_ms > step ms`. One run
   has to show `reading === true`: 1 node, cloud IO, small splits.
   - Another has to show `reading === false`: 1 node, fast IO, 4000-row files with
     40 sums, so the CPU work is longer than the next split's prefetch.
   - The finding asked for the same split to show reading at one step and read at a
     later one. That does not happen with the cost model: every step between a
     prefetch's start and the split's start falls at the same instant, the end of
     the split before. So the two values are shown in two runs.
   - With the flag inverted in `sim.ts` (`<=` in place of `>`), both tests fail.
2. **Note, left as it is.** Prefetched blocks are kept until the split ends, as the
   spec says.
3. **Note, left as it is.**
4. **Note, done.** `WorkerMemory.toDisk` now drops prefetched blocks on disk for a
   piece only when dropping all of them would make the piece fit. Otherwise
   `OutOfDiskError` is the only effect. The test in `memory.test.ts` now asserts
   that the young prefetch is kept and that the disk still holds 70 bytes after the
   error. Without the new condition the test fails. The README's memory-manager
   paragraph says "if that makes it fit".
5. **Note, for task 07.**

Checked: the type check, `npm run test:changed` (314 tests) and
`npm run lint:prose -- main`.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 08:14 | 39 | 127k |
| 1 | review | 2026-12-04 08:53 | 3 | 133k |
| 2 | implement (fixes) | 2026-12-04 08:57 | 11 | 47k |
