---
id: 04-one-worker-per-node
status: approved
depends_on: [03-model-cores-and-prefetch]
origin: planned
---

# 04: One worker per node runs a split per core, with one memory manager and cache

## Goal

kostka runs one worker on each node; it runs up to `cores` splits at once, one per
core thread, sharing one memory manager (the whole node's memory) and one cache of
hash tables. `workersPerNode` is gone. Serves G2.

## Context

- Spec: "The worker: one per node, a split per core", "Failures and limits",
  "Compatibility", "Workbench and docs".
- Code: `src/engines/kostka/sim.ts` (placement, `threadOf`, `workersPerNode`, the
  memory share), `src/engines/kostka/worker/worker.ts` (`WorkerNode`: queue, `next()`,
  running one split), `worker/memory.ts` (`WorkerMemory`, `SpillSink`),
  `src/engines/kostka/engine.ts` (`kostkaSettings`, `MAX_WORKERS_PER_NODE`),
  `src/cluster/thread.ts`, `src/ui/app/store.ts`, `src/ui/app/query.tsx`, the
  kostka views in `src/ui/app/engines/kostka/`, `test/helpers/sql-cases.ts`,
  `test/api/sql-vs-sqlite.test.ts`, the recovery tests.
- The coordinator's queue limit is not changed here (task 05): the simulation still
  gives it `queueDepth: 2` per pipeline. With 1 core per node, runs keep their shape.
- A hash table two running splits need is built once: the second waits for it or uses
  it. Each running split has its own `SpillSink`; a split whose state doesn't fit
  fails alone.
- Ids: worker *n* is on node *n*. Tests that relied on 2 workers per node to make
  worker and node ids differ use 2 cores per node, so thread and worker ids differ.
  Update `AGENTS.md`'s "2 runners per node" in Code and tests.
- Times change with concurrency only on multi-core nodes; if the golden fixture
  (`test/api/golden.test.ts`) changes, check only times changed and record it again.
- The workbench: the Workers view shows one worker per node with its running splits
  (one per core) and its queued ones. Check it in headless Chromium (load data on the
  Tables tab first).
- `README.md`: the kostka engine sections (workers, memory share, the flow) and
  anything naming `workersPerNode`. The model already describes this (task 03).

## Acceptance criteria

1. `grep -rn workersPerNode src test README.md AGENTS.md` finds nothing, and kostka's
   unknown-setting error lists shufflePartitions, joinStrategy and runtimeFilters
   only. Checked by: the grep, and a test in `test/engines/kostka/engine.test.ts`.
2. On 2 nodes with 2 cores each, two splits run at the same time on one worker, each
   on its own thread. Checked by: a test on the timeline's units in
   `test/engines/kostka/execution.test.ts`.
3. On 1 node with 2 cores, a broadcast join builds its hash table once, though two
   probe splits run at the same time. Checked by: a test on the worker's cache and the
   build's metrics.
4. On a node with 2 cores, one running split's `OutOfMemoryError` for state fails
   only that split; a worker's memory share is the node's whole memory. Checked by:
   tests in `test/engines/kostka/worker/`.
5. Every `sql-vs-sqlite` configuration and the recovery tests (a node stopped at many
   steps) give SQLite's rows with 2 cores per node. Checked by: the full tier on CI.
6. The Workers view shows each worker's running splits by core; checked in headless
   Chromium, in the Log.
7. The type check and `npm test` pass; CI passed on the last commit (the full tier and
   `npm run tla`, traces included, with only task 03's `KNOWN_TRACES`).

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

### Round 1: implementation (2026-12-04)

**Commits:** bb7b59b (one worker per node, a split per core, one memory manager and
cache), cdeaa64 (golden entries for 2 cores; a test's comments). CI on cdeaa64:
https://github.com/pawojcik/kostka/actions/runs/47253468374 — passed (type check,
the full tier in its groups, every tla configuration, `--traces` with only task 03's
`KNOWN_TRACES`, `--mutations`).

**Design.**
- `sim.ts` places worker *n* on node *n* with `cores` threads (`cluster.thread`). A
  split still runs atomically in one loop step; "a core is free" is the worker's
  thread with the earliest clock: `runnable()` offers each worker's oldest split
  (`WorkerNode.next()`, unchanged) on that thread, so two splits of one worker lay
  out over the same simulated time on two threads. The port `begin` takes the thread
  `runUnit` chose (asserted on both sides).
- `WorkerMemory`'s share is the node's whole memory; each running split has its own
  operator instances and its own context (the `SpillSink` that pays for spills).
- Hash table built once: the cache entry records `readyAt` (the builder's cursor when
  built); a split that hits it earlier waits (`UnitContext.waitUntil` →
  `Unit.waitUntil`), a new segment kind `wait:table` (added to `WAITS` in
  `core/time.ts`; the timeline's legend shows it only when a unit waited for one).
- `state(at)`: each worker frame has `cores` (was `thread`) and `running`: the splits
  whose [start, end) holds the loop's time at that step (`times[seq]`, recorded per
  step). The Workers view shows a chip per core (split and pipeline, or idle); the
  timeline's lanes are named `W0 · core 0`.
- `workersPerNode` removed from `engine.ts` (and `MAX_WORKERS_PER_NODE`), `sim.ts`,
  the workbench (store, options, notes), the README, `AGENTS.md` and the tests; the
  planner's `workers` is `nodes`. The `cluster: { workers }` error now says to give
  `nodes` and `cores`.

**Departures / assumptions checked.**
- Splits run atomically, so memory is not shared in simulated time between two
  splits that overlap on two cores: the second's holds start after the first's run
  released its own (the same simplification `workersPerNode` had with the node's
  accounts). The criterion-4 test is therefore on `WorkerMemory` with two sinks.
- "Every sql-vs-sqlite configuration ... with 2 cores": read as the spec's
  Compatibility says ("use cores: 2 instead" of workersPerNode): the configuration
  that had `workersPerNode: 3` is now `{ nodes: 2, cores: 2 }` (also the local tier's
  config); the other configurations keep 1 core. The fault-tolerance tests keep
  1 core (trace validation mirrors them, `Cores` 1 until task 07); the recovery tests
  with 2 cores are new ones (below).
- Golden fixture: the 1-core entries are unchanged (all 81 recomputed equal). The full
  tier also runs 2 cores, where times now differ (62 of 81 digests) and one query's
  step count changed (211 → 210: "2: select u.name, sum(o.amount) from users u,
  orders o, items i ..."); those runs got their own entries (`<key> · 2 cores`) and
  `golden.test.ts` reads them.
- Trace test: with one worker per node, worker and node ids are equal; the test that
  kept them apart now checks that a record names the worker, not the thread (a split
  of W1 on thread 0, of W0 on thread 1). Its stop moved from 40 to 41 steps: on 2
  cores no stop at 40 gives both a lost event and a lost-piece SplitFailed (searched
  10..120; 41 does).

**Criteria.**
1. `grep -rn workersPerNode src test README.md AGENTS.md` finds nothing. The error
   lists the three settings: "a wrong setting fails with what it must be" in
   `test/engines/kostka/engine.test.ts` (regex anchored with `$`), and "it plans for
   one worker per node".
2. `execution.test.ts`, "2 nodes of 2 cores: a worker on each, and two splits of one
   worker run at the same time, each on its own thread" (overlapping units of one
   worker on different threads; each worker used both threads). Also "state(at): the
   splits running on each core ...". With `freeFirst` always returning thread 0, both
   fail.
3. `execution.test.ts`, "1 node of 2 cores: a broadcast join builds its hash table
   once, though two probe splits run at the same time": `builds` sums to 1 over the
   probe splits' HashProbe state, one report says it built the table, the cache's
   hits = probe splits − 1, two probe splits overlap on two threads, and one waited
   (`wait:table`) while the other built it. `io: "none"` makes the scans end together
   (with cloud IO the second split's storage read queues behind the first's, and the
   table is ready before it needs it). With `run.waitUntil` removed, the test fails.
4. `test/engines/kostka/worker/memory.test.ts`, "two splits running at once share it:
   the state of one that doesn't fit fails that split alone"; new
   `test/engines/kostka/worker/worker.test.ts`: the share is the node's memory (fails
   with the share halved), and on 1 node of 2 cores a split whose state doesn't fit
   fails on its own state, splits finished on both cores, and no state of a failed
   split is held.
5. The 2-core `sql-vs-sqlite` configuration (local and full tier), and the new
   recovery tests "2 cores per node, a node stopped at any step (shuffle join |
   broadcast join with a limit)" (every fourth step, one WorkerGone each), plus "what
   W1 sent and was not delivered is lost": passed on CI's full tier.
6. Headless Chromium (sample data loaded on the Tables tab, "Sample · revenue per
   city", 2 nodes × 2 cores, cost model, Next split six times, Workers tab): lanes
   `W0 · core 0` … `W1 · core 1`; at step 10 "W0: core 0: P1 split 2, core 1: P1
   split 1", at step 11 also "W1: core 0: P1 split 3", at step 19 one core idle;
   cards say "2 cores", "memory … of 2.0 MB (the node's)", and the queued splits.
7. Type check clean; `npm run test:changed -- main` 346/346 locally; CI passed on
   cdeaa64 (see above).

**Gotchas.**
- Headless Chromium's renderer crashed ("Inspector.targetCrashed") on the first Step
  of any query, on main's build too: /tmp (a 454 MB tmpfs) was 96% full and Chromium
  put its shared memory there ("Less than 64MB of free space in temporary directory
  for shared memory files"). Starting it with `TMPDIR=/dev/shm` (and without
  `--disable-dev-shm-usage`) fixed it. `npm run dev` beside Chromium also starved
  memory; a `python3 -m http.server` on the built `docs/` is lighter.
- The worktree guard refused python heredocs containing `${...}` and any command with
  `git checkout` after `&&`: put scripts in files, run git commands alone.
- The golden fixture has no recorder: a scratch script (`goldenOf` over
  `GOLDEN_CASES`, cores 1 and 2) recorded the 2-core entries and checked the 1-core
  ones unchanged.

### Round 1: review of bb7b59b..cdeaa64 (2026-12-04)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47253468374 on cdeaa64: passed

Checks run in the worktree: the type check is clean, `npm run build` builds, and
`npm run test:changed -- main` passed 346 of 346 (local tier, 51.7 s). Mutation: with
`run.waitUntil(c.readyAt)` commented out in `worker.ts`, the criterion-3 test fails
("a probe split waited for the table being built").

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `workersPerNode` gone; the error lists 3 settings | Met, tested | the grep finds 0 lines; `test/engines/kostka/engine.test.ts`: "a wrong setting fails with what it must be" (anchored with `$`), "it plans for one worker per node" |
| 2 | 2 nodes × 2 cores: two splits at once on one worker, own threads | Met, tested | `execution.test.ts`: "2 nodes of 2 cores: a worker on each, and two splits of one worker run at the same time, each on its own thread"; also "state(at): the splits running on each core …" |
| 3 | 1 node × 2 cores: broadcast table built once, two probes at once | Met, tested | `execution.test.ts`: "1 node of 2 cores: a broadcast join builds its hash table once …" (builds, the cache's hits, overlap, `wait:table`); it fails without the wait (I checked) |
| 4 | one split's state OOM fails only it; share = node's memory | Met, tested | `worker/memory.test.ts`: "two splits running at once share it …"; `worker/worker.test.ts`: both tests. See finding 1 for what the simulation does not model |
| 5 | sql-vs-sqlite and recovery with 2 cores | Met, tested | `sql-cases.ts` CONFIGS[4] `{ nodes: 2, cores: 2 }` (also the local tier); the new recovery tests "2 cores per node, a node stopped at any step (shuffle join \| broadcast join with a limit)"; passed in the full tier on the CI run above |
| 6 | Workers view shows running splits by core | Met, not tested (browser) | I ran it in headless Chromium on the built `docs/`: sample data loaded, "Sample · revenue per city", 2 cores, Next split × 6, Workers tab: lanes `W0 · core 0 / W0 · core 1 / W1 · core 0 / W1 · core 1`; "W0 … 2 cores … core 0: P2 split 5 \| core 1: P2 split 6 … OF 2.0 MB (THE NODE'S)"; "W1 … core 0: idle \| core 1: idle \| QUEUED: P2 4, 7". The view's data (`running`) is tested by the state(at) test; a test of the drawing isn't practical without a browser in the tests |
| 7 | type check, `npm test`, CI full tier and tla | Met | the CI run above (type check, test groups, tla, traces with task 03's `KNOWN_TRACES`) |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `WorkerNode` (one per node, a split per core) | changed | ✓ header rewritten | ✓; but see finding 1 | through the simulation (`worker.test.ts`, `execution.test.ts`) |
| `Cached.readyAt` and the wait on a cache hit | added | ✓ | ✓ (a split that needs it earlier waits) | through the simulation; fails when removed |
| `UnitContext.waitUntil` / `Unit.waitUntil` | added | ✓ | ✓ (no-op when `at` ≤ cursor) | indirectly: finding 4 |
| `RunningSplit`, `WorkerFrame.cores` | added (sim's state) | ✓ | ✓ | `execution.test.ts` state(at) test |
| `wait:table` in `WAITS` (`core/time.ts`) | added | ✓ | ✓ | `units.test.ts`, `execution.test.ts` |

#### Findings

1. **Should fix** (docs): `README.md:588-598`, `src/engines/kostka/worker/worker.ts:15-19`
   - **What:** The README says the node's memory is shared by the worker's running
     splits, and that a split whose state doesn't fit fails while the others go on.
     But a split runs atomically in one loop step, so the state of two splits that
     overlap in time on two cores is never held at the same time: each split can use
     the node's whole memory. The Log states this simplification; the README and the
     code don't.
   - **Why:** AGENTS.md, Writing, and "README.md is the spec": a learner reading
     "its running splits share it" will expect two big hash tables on two cores to
     compete for memory, and they don't.
   - **Do:** Add one or two sentences to the README's memory manager paragraph and to
     `worker.ts`'s header (or `sim.ts`'s "Transport and executor" bullet), for
     example: "Splits run one after another in the simulation, even when their times
     overlap, so the state of two running splits is never held at once: each may use
     the node's whole memory. Their pieces stay held, and do count against it."
2. **Should fix** (docs): `README.md:1764`
   - **What:** The line "run a split per core. A toy engine registered only in the
     tests runs through the Database and the" is about 98 characters: the paragraph
     was not rewrapped after the edit.
   - **Why:** LEARNINGS, "Edited paragraphs are left wrapped badly".
   - **Do:** Rewrap that paragraph (lines 1760-1766) to the README's width (85).
3. **Note** (test): `test/engines/kostka/worker/worker.test.ts:44`
   - **What:** The comment says the split on the other core "ran on and failed or
     finished by itself", but nothing asserts it. Since splits run atomically, it
     can't go otherwise. Also `execution.test.ts:598`, `key(e.result()),key(`, lacks
     a space.
   - **Do:** Either drop the claim from the comment or say why it holds (splits run
     one at a time in the simulation); add the space.
4. **Note** (test): `src/cluster/thread.ts:210`
   - **What:** `Unit.waitUntil` is a new method of the cluster's threads, tested only
     through kostka's execution test. Its `waits` parameter can only be `"table"`, so
     it carries nothing.
   - **Do:** If you touch it: drop the parameter (put `"wait:table"` directly), and
     add a case to `test/cluster/node.test.ts` that a unit waits from its cursor to
     `at` as one `wait:table` segment, and does nothing when `at` is not later.
5. **Note** (code): `src/engines/kostka/sim.ts:205` and `:514`
   - **What:** For a process step, `times[seq]` is the split's start, while the
     step's `ms` is its end; and a split that starts at exactly `now` on the other
     core, but runs in a later loop step, is not yet in `units`, so it shows as idle.
     The comment "every split that started by then is in `units`" is therefore true
     only for splits that started strictly before.
   - **Do:** Say in the comment that a step's time is when it happened (a split's
     start for a process step), and that a split starting at the same instant shows
     from its own step on.

### Round 2: answers to review 1 (2026-12-04)

Commit 12baefb.

1. Fixed. The README's memory manager paragraph and `worker.ts`'s header now say that the simulation runs a worker's splits one after another, even when their times overlap on two cores. So the state of two running splits is never held at once, and each may use the node's whole memory; the pieces they wrote stay held and count against it. The README no longer says the running splits "share" the memory.
2. Fixed. The README paragraph on the golden fixture is rewrapped; no line I added is over 87 characters.
3. Done. The comment at `worker.test.ts:44` now says why each failure is its split's own (the splits run one after another), and the missing space at `execution.test.ts:598` is added.
4. Done. `Unit.waitUntil(at)` has no `waits` parameter now; it puts `"wait:table"` directly. There is a new test in `test/cluster/node.test.ts`: "waitUntil: a unit waits from its cursor to the time given as one wait:table segment, holding no resource; nothing if that time is not later". In it, another thread's disk read isn't delayed, and an earlier time adds nothing.
5. Done. The comment in `sim.ts` `state()` says what a step's time is: a split's start for a process step, though the step's `ms` is its end. It also says that a split starting at the same instant shows from its own step on.

`npm run test:changed`: 330 of 330 passed; the type check is clean. CI on 12baefb: see the report.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 03:04 | 57 | 341k |
| 1 | review | 2026-12-04 04:03 | 9 | 140k |
| 2 | implement (fixes) | 2026-12-04 04:11 | 6 | 16k |
