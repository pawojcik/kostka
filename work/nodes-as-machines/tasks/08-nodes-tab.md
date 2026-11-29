---
id: 08-nodes-tab
status: in-progress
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

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
