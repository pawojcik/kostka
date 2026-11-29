---
id: 08-nodes-tab
status: approved
depends_on: [05-kostka-workers-per-node, 06-spark-executors-and-slots, 07-node-metrics]
origin: planned
---

# 08: The workbench shows the machines and the engines apart

## Goal

A shared **Nodes** tab, the same for every engine, shows a card per node with its
status, cores, memory and disk, its Stop button, and four charts over simulated time
(CPU; network in and out; disk read and write; memory and disk used), with a line at
the shown step's time. The engines' own tabs show only the engine's concepts, each
with the node it runs on. Serves **G6**, and closes the project (all goals).

## Context

- Spec: **Workbench and docs** (all of it), **Goals G6**.
- The series come with the state (task 07): `state.nodes[i].metrics`. The workbench
  draws them as SVG of its own (no new dependency); the charts share one time axis
  across nodes.
- Shared tabs are listed in `src/ui/app/query.tsx` (`SHARED_TABS`, and where the
  tabs are built); `SubTab` is in `src/ui/app/store.ts`. The Nodes tab comes after
  the engine's own tabs.
- The Stop button (`StopButton` in `src/ui/app/timeline.tsx`) moves to the Nodes
  tab. The Workers and Executors tabs (`src/ui/app/engines/kostka/workers.tsx`,
  `src/ui/app/engines/spark/executors.tsx`) drop the machine numbers (bytes moved,
  the node's disk) and say when a runner's node is gone.
- Tutorials (`src/ui/app/tutorial.tsx`) use `data-tour` names such as `stop-<n>` and
  `wcard-<n>`: steps that use them are updated. A new tutorial step shows the Nodes
  tab: a query on 2 nodes, the CPU and network charts, and a node stopped.
- Check the workbench in a browser with `npm run dev`, loading data on the Tables tab
  first.

## Acceptance criteria

1. The function that turns a node's series into chart points maps bucket *i* to its
   span's time and its value to the chart's height, scaled to the highest value of
   all nodes (or to the capacity, for memory and disk). Checked by: a test in
   `test/ui/`.
2. The workbench has a Nodes tab for both engines, with a card per node and its 4
   charts, a line at the shown step's time that moves as the step changes, and a Stop
   button that stops the node. Checked by: a run in the browser for both engines, on
   2 nodes, stepping through a query and stopping a node.
3. The Workers and Executors tabs show workers and executors with their node, and no
   machine numbers; a runner whose node is gone says so. Checked by: a run in the
   browser for both engines.
4. Every tutorial runs to its end as written, and the new Nodes step shows the
   charts and a stopped node. Checked by: going through each tutorial in the browser.
5. `README.md`'s workbench section describes the Nodes tab, and no part of the README
   still says a worker or executor is a node or a slot is a core. Checked by: reading
   it.
6. Every query returns the same rows as before for every engine and setting; the
   existing tests of simulated time pass unchanged; the type check, `npm test` and
   `npm run build` pass. Checked by: `npm test`, the type check and the build.

## Log

### Round 1: implementation (2026-11-29)

Commit: 264dc01 (branch `worktree-agent-a0372d3befba54fbc`).

**Assumptions checked.** The worktree's branch was made from 1b72c9f, before tasks
01-07 were merged. `git merge --ff-only main` moved it to 5be094c (07 approved)
first. Everything else held:
- `state.nodes[i].metrics` is a `NodeMetrics` (`cluster/metrics.ts`): 120 spans cut to
  the shown step's elapsed time, with the same `bucket_ms` for every node
  (`loop.ts: nodesAt`).
- `SHARED_TABS`, `SubTab` and `StopButton` were where the task says.

**Design.**
- `src/ui/app/charts.ts` (new, no DOM):
  - `seriesPoints` maps span i to [i·bucket_ms, (i+1)·bucket_ms] on an axis that ends
    at `end_ms`, and maps its value to a height scaled to `top`.
  - `nodeCharts` builds every node's 4 charts, with one scale per chart. CPU is scaled
    to 1 (every core busy). Network in/out and disk read/write are scaled to the
    highest value on any node. Memory and disk used are scaled to their capacities.
  - The time axis ends at the latest step's elapsed time, so an earlier step's series
    fill only part of it.
  - The tops also count the latest step's series (`scaleTo`), so the scale does not
    jump while stepping back and forth.
- `src/ui/app/nodes.tsx` (new): the Nodes tab.
  - A card per node: its status, cores, memory and disk with their peaks, the
    engine's threads on it (named by `threadName`), its byte totals, Stop, and 4 SVG
    charts with a dashed line at the shown step's time.
  - `stop` and `StopButton` moved here from `timeline.tsx`.
  - data-tour names: `stop-<n>` (kept), `ncard-<n>`, `ncpu-<n>`, `nnet-<n>`, `nodes`.
- The tab is shared: `"nodes"` is in `SubTab` and `SHARED_TABS`, placed after the
  engine's own tabs.
- Workers tab:
  - No Stop, no node bytes, no "of the node's disk".
  - A worker's time by category now comes from its own units (as Executors already
    did), not from the node.
  - A chip says "on node n" or "node n is gone".
- Executors tab: the same changes.
- kostka's Query state cards: Stop is replaced by the node's number ("node n gone").
- Tutorials:
  - "A worker fails" stops node 1 (and later every node) on the Nodes tab. New
    steps: "W1 and its node", "Node 1 is gone".
  - The Spark tutorial (2 nodes) gains Nodes steps: open Nodes, the CPU chart, the
    network chart, back in history, the charts as they were, and "Node 1 is gone"
    after the stop.
  - Added the missing `data-tour="events"` to the Steps view: Spark's "FetchFailed"
    step pointed at it and showed no ring.
- README:
  - The workbench section: the Nodes tab, Workers and Executors without Stop, the
    tutorials.
  - The `WorkerGone` row.
  - The layout line for Spark's sim.ts: "one executor per node" is now "its executors
    placed on the nodes".
  - The tests section: "1, 4 and 8 nodes", "a stopped node", and the chart test.

**Criteria.**
1. `test/ui/charts.test.ts` (9 tests) covers:
   - mapping each span to its time;
   - an earlier step filling only part of the axis;
   - clamping;
   - network and disk IO scaled to the highest value on all nodes;
   - CPU scaled to 1;
   - memory and disk scaled to their capacities.
2. Checked in headless Chromium driven over CDP, with `npm run dev` and the sample
   loaded on the Tables tab. Query: "revenue per city" on 2 nodes, once on kostka and
   once on Spark.
   - The Nodes tab comes after the engine's own tabs.
   - 2 cards and 8 charts.
   - The line was at x=300 (of 300) at the latest step. After dragging History back
     it moved to x=81 (kostka) and x=210 (Spark), and Stop was disabled there.
   - At the latest step, Stop on node 1 made its card "gone".
   - Run to the end finished "done".
   - The screenshots looked right.
3. Same runs:
   - Workers tab: "W0 on node 0 · 3 splits…" and "W1 node 1 is gone / gone with
     node 1…".
   - Executors tab: "Executor 1 node 1 is gone / gone with node 1…".
   - No byte or node-disk numbers on either tab.
4. All six tutorials ran to their end. A script did what each step's todo asks and
   checked that the ring finds each step's target.
   - No step got stuck, and no action was unknown.
   - Only the three closing steps, which have no target, showed no ring.
   - The Spark tutorial's Nodes steps (24-28 and 32) showed the charts, the line back
     in history, and the stopped node.
5. I read the README through for the Nodes tab and for "worker/executor is a node"
   and "slot per core", and fixed the lines named above.
6. The type check (`npx tsc … --noUnusedLocals --noUnusedParameters`) passes,
   `npm test` gives 504 pass and 0 fail, and `npm run build` passes. No engine code or
   test of simulated time changed.

**Criteria changed:** none. **Departures from the design:** none.

**Gotchas:**
- node and npm are not on PATH in agent shells; they are in `~/.local/node/bin`.
- `npm run dev` copies style.css only when the worker bundle rebuilds, so a change to
  the CSS alone needs a server restart.
- There is no browser tool for the agent; headless
  `chromium --remote-debugging-port` plus a small CDP script over Node's global
  WebSocket worked.
- A node's metrics can run past the time it was stopped (units are booked ahead on
  their thread's clock), so a stopped node's charts do not go flat at the stop.
- The harness refused the edit to the task file in the main checkout; the
  orchestrator pasted this entry.

Files: new `src/ui/app/charts.ts`, `src/ui/app/nodes.tsx`, `test/ui/charts.test.ts`;
changed `src/ui/app/{query.tsx,store.ts,timeline.tsx,tutorial.tsx,events.tsx}`,
`src/ui/app/engines/kostka/{workers.tsx,state.tsx,views.tsx}`,
`src/ui/app/engines/spark/executors.tsx`, `src/ui/style.css`, `README.md`.

### Round 1: review of 264dc01..264dc01 (2026-11-29)

**Verdict:** Changes needed (1 blocking)

Checks run in the worktree: the type check passes; `npm test` gives 504 pass, 0 fail;
`npm run build` passes. I broke `charts.ts` on purpose twice (the scale taken from one
node only; span *i* ending at *i* + 2): `test/ui/charts.test.ts` failed 2 and 3 tests,
then I restored the file.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | series to chart points, scaled to all nodes or capacity | Met, tested | `test/ui/charts.test.ts`: "span i goes from i × bucket to (i + 1) × bucket…", "an earlier step's series fill the axis only up to its time", "network and disk IO are scaled to the highest value on any node", "CPU is scaled to every core busy", "memory and disk used are scaled to their capacities", "series that only set the scale do not get charts"; both mutations above fail them |
| 2 | Nodes tab for both engines: cards, 4 charts, moving line, Stop | Met, not tested | my own run in headless Chromium (CDP), `npm run dev`, sample loaded on Tables, "revenue per city" on 2 nodes: kostka tabs "Plan, Program, Query state, Workers, Nodes, …", Spark "…, Executors, Nodes, …"; 2 cards and 8 charts each; the line at x=300 at the latest step, x=74 (kostka) and x=218 (Spark) back in history, Stop disabled there; Stop on node 1 at the latest step made its card "gone"; run to the end "done"; screenshots looked right. A DOM test is not practical: the repo has no browser test harness, and the logic behind the view is in `charts.ts`, which is tested |
| 3 | Workers and Executors: their node, no machine numbers, "node gone" | Met, not tested | same runs: "W0 on node 0 …", "W1 node 1 is gone / gone with node 1 …"; "Executor 1 node 1 is gone / gone with node 1 …"; no byte or node-disk numbers in the cards. Not practical to test for the same reason; but the new time-by-category logic behind the Workers card is untested: finding 1 |
| 4 | every tutorial runs to its end; Nodes step shows charts and a stopped node | Met, not tested | I ran all six tutorials with a script that does each step's todo: none stuck, no unknown action, rings on every step but the closing ones. Spark's steps 24-28 show the charts and the line back in history, step 32 the gone node 1; "A worker fails" stops node 1 and then every node, and ends in "every worker is gone" |
| 5 | README describes the Nodes tab; no "worker/executor is a node", no "slot is a core" | Met, not tested | read the workbench section (Nodes tab, Workers and Executors without Stop, tutorials) and grepped for "slot per core", "one executor per node", "stopped worker", "on N workers": none left that says a runner is a node |
| 6 | same rows; time tests unchanged; type check, tests, build | Met, tested | `npm test` 504/0, type check and build pass; the diff touches no engine code and no test of simulated time |

#### Domain concepts

No domain concept (planning, coordinator, workers, driver, executors, cluster) is
added or changed. The new UI concepts:

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `charts.ts` (`ChartAxes`, `seriesPoints`, `nodeCharts`, `NodeSeries`, `ChartLine`) | added | ✓ header says what it is and why it is apart from the drawing | ✓ small, typed, readonly; clamping and the 0 cases stated; pure functions with no failure | ✓ `test/ui/charts.test.ts` |
| `NodesView`, `StopButton` (`nodes.tsx`) | added (Stop moved from `timeline.tsx`) | ✓ | view | checked in the browser |

#### Findings

1. **Blocking**: `src/ui/app/engines/kostka/workers.tsx:32` and `src/ui/app/engines/spark/executors.tsx:33`
   - **What:** the Workers tab now sums each worker's units into runs, busy time and
     time by category with a `timeOf` that is a copy of the Executors tab's `timeOf`;
     only the field it filters on differs (`u.worker` or `u.executor`). This logic
     behind the Workers card is new and no test checks it.
   - **Why:** no copied logic (review rule, "No workarounds"); every new behaviour is
     tested, and for a view "the logic behind the view still needs a test".
   - **Do:** move it into one function in a shared UI module (for example
     `timeByRunner(units, isMine): { runs, busy, tm }` in a new `src/ui/app/runners.ts`,
     or next to `TimeBar` if that reads better), use it from both tabs, and add a test
     in `test/ui/` with units of two runners that asserts each one's runs, busy time
     (sum of `end_ms - start_ms`) and the per-category sums.
2. **Should fix**: `src/ui/app/nodes.tsx:98`
   - **What:** the card says "1 tasks" and "1 splits" (seen in the browser on both
     engines): the unit noun always gets an "s".
   - **Why:** the workbench's text is read by someone learning (`AGENTS.md`, Writing).
   - **Do:** write `{v.unitNoun}{nd.runs === 1 ? "" : "s"}`, as the cores count on the
     line above already does.
3. **Note**: a gone node's card still shows memory or disk used (Spark tutorial
   step 32: node 1 "gone", "disk 478 B of 16.0 MB"), and the implementor saw a
   stopped node's charts run past the time it was stopped. Both come from the node's
   frame and metrics (tasks 04 and 07), not from this task, but the tutorial says
   "Node 1 is gone, with everything on it … it will do nothing more". Worth a look by
   the orchestrator (an ad hoc task if it is a real bug in the frame or the metrics).

### Round 2: answers to review 1 (2026-11-29)

Commit: 086073d (on `worktree-agent-a0372d3befba54fbc`, after 264dc01).

1. **Blocking (copied `timeOf`)**: fixed.
   - New `src/ui/app/runners.ts` with `timeByRunner(units, isMine): { runs, busy, tm }`. It has a header comment and typed `RunnerUnit` and `RunnerTime` interfaces.
   - The Workers tab and the Executors tab both use it. Only their filter differs (`u.worker` or `u.executor`).
   - New `test/ui/runners.test.ts`: units of two runners. It asserts each runner's runs, its busy time (the sum of `end_ms - start_ms`) and its sums per category, and that a runner with no units has 0 runs, 0 busy and no categories.
   - README tests section: added a mention of the new test.
2. **Should fix ("1 tasks", "1 splits")**: fixed in three places, all with a singular for 1:
   - the Nodes card (`{v.unitNoun}{nd.runs === 1 ? "" : "s"}`);
   - the Workers card ("1 split");
   - the Executors card ("1 task").
3. **Note**: not mine. The orchestrator made it ad hoc task 09.

Verification:
- Type check passes.
- `test/ui/runners.test.ts` and `test/ui/charts.test.ts`: 11 pass.
- `npm run build` passes.
- Full `npm test`: 506 pass, 0 fail.
- Browser: Spark on 2 nodes in headless Chromium, the same script as round 1. The Executors cards still show "on node 0 · 2 tasks · busy 591 ms" and "gone with node 1 · 3 tasks …". The Nodes tab, the line moving back in history, and Stop all behave as in round 1.

Gotcha: `node --test test/ui/` (a directory) fails with "test failed"; name the files instead. Also, a TaskStop on a background `npm run dev` can leave `node tools/build.mjs --serve` running and holding port 8765. Check with `ss -ltnp` and kill it yourself.

### Round 2: review of 264dc01..086073d (2026-11-29)

**Verdict:** Approved

Checks run in the worktree: the type check passes; `npm test` gives 506 pass, 0 fail;
`npm run build` passes. I broke `timeByRunner` on purpose (busy summed `end_ms` instead
of `end_ms - start_ms`): `test/ui/runners.test.ts` failed, then I restored the file.

**Earlier findings:**
1. **Blocking (copied `timeOf`, untested)**: resolved. `src/ui/app/runners.ts` has one
   `timeByRunner(units, isMine)`, with a header comment and typed, readonly
   `RunnerUnit` and `RunnerTime`. Both tabs use it, and only their filter differs.
   `test/ui/runners.test.ts` checks two runners' runs, busy time and sums per
   category, and a runner with no units.
2. **Should fix ("1 tasks", "1 splits")**: resolved on the Nodes, Workers and
   Executors cards (`nodes.tsx:98`, `workers.tsx:50`, `executors.tsx:60`). I checked
   this in the code, not in the browser: the change is only text.
3. **Note (a gone node still shows disk used, and its charts run on past the stop)**:
   moved to ad hoc task 09. It is out of this task's scope.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | series to chart points, scaled to all nodes or capacity | Met, tested | `test/ui/charts.test.ts` (unchanged since round 1, when two mutations made it fail) |
| 2 | Nodes tab for both engines: cards, 4 charts, moving line, Stop | Met, not tested | round 1's browser run. Round 2 changed only a plural in `nodes.tsx`. A DOM test is not practical because the repo has no browser test harness |
| 3 | Workers and Executors: their node, no machine numbers, "node gone" | Met, not tested (the view); the logic behind it is tested | round 1's browser run; `test/ui/runners.test.ts`: "sums only the runner's own units", "a runner with no units ran nothing" |
| 4 | every tutorial runs to its end; the Nodes step shows charts and a stopped node | Met, not tested | round 1's run of all six tutorials; round 2 changed no tutorial |
| 5 | README describes the Nodes tab; no "a runner is a node" or "a slot is a core" | Met, not tested | read in round 1; round 2 only adds the runners test to the tests section |
| 6 | same rows; time tests unchanged; type check, tests, build | Met, tested | `npm test` 506/0, the type check and the build pass |

#### Domain concepts

No domain concept is added or changed. The new UI concept:

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `runners.ts` (`timeByRunner`, `RunnerUnit`, `RunnerTime`) | added | ✓ | ✓ small, typed, readonly; the case with no units is stated; a pure function that cannot fail | ✓ `test/ui/runners.test.ts` |

#### Findings

No new findings.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-11-29 11:03 | 37 | 229k |
| 1 | review | 2026-11-29 11:41 | 35 | 134k |
| 2 | implement | 2026-11-29 12:10 | 12 | 17k |
| 2 | review | 2026-11-29 12:22 | 16 | 75k |
