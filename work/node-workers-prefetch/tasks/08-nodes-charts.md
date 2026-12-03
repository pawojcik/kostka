---
id: 08-nodes-charts
status: todo
depends_on: []
origin: planned
---

# 08: The Nodes tab shows full-width cards with readable charts and a shared cursor

## Goal

Each node is a full-width card whose charts (CPU, network, disk IO, memory and disk
used) are taller, have time and value axes, and show every series' value at the time
under the pointer, at the same time on every node's charts. Both engines use it.
Serves G5.

## Context

- Spec: "The Nodes tab".
- New dependency: uPlot (agreed with the user), pinned to an exact version in
  `package.json` like the others, with its CSS bundled by `tools/build.mjs`.
- Code: `src/ui/app/nodes.tsx` (`Chart`, `NodesView`), `src/ui/app/charts.ts`
  (`nodeCharts`, scales; keep the data side here, tested without a browser),
  `test/ui/charts.test.ts`, `src/ui/style.css` (`.ngrid`, `.ncard`, `.nchart`),
  `src/cluster/metrics.ts` (`NodeMetrics`, `bucket_ms`).
- Keep: one time axis from 0 to the latest step's time for every node; the line at
  the step shown; scales shared across nodes (capacity for CPU, memory and disk;
  the busiest node for network and disk IO); the Stop button and the totals.
- Tutorials point at the Nodes charts (`data-tour` ids `nodes`, `ncard-N`,
  `ncpu-N`, `nnet-N`): keep them working, and update tutorial text that describes
  the charts.
- Check in headless Chromium (load data on the Tables tab first) with both engines,
  2 nodes, stepping through a query; light and dark if the workbench has both.
- `README.md`: the Nodes tab.

## Acceptance criteria

1. On a query run on 2 nodes, the Nodes tab shows one full-width card per node, and
   each chart has a time axis in ms and a value axis in its unit (%, MB/s, MB).
   Checked by: headless Chromium, with a screenshot path and what it showed in the
   Log.
2. Pointing at a time on one node's chart shows each series' value at that time in
   every chart's legend, on every node. Checked by: headless Chromium (a CDP mouse
   move, then reading the legends), in the Log.
3. The series and scales given to uPlot are what `charts.ts` computes: shared scales
   across nodes, the step's line, a series that ends at the step shown. Checked by:
   tests in `test/ui/charts.test.ts`.
4. Both engines' Nodes tabs work, and the tutorials that point at the Nodes tab reach
   their targets. Checked by: headless Chromium, in the Log.
5. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the last
   commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
