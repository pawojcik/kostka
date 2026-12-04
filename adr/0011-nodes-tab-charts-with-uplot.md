# 0011: The Nodes tab draws its charts with uPlot, with a shared cursor

- **Status:** Accepted (2026-12-04)
- **Project:** `work/node-workers-prefetch/spec.md`
- **Affects:** `src/ui/app/nodes.tsx`, `src/ui/app/charts.ts`, `src/ui/style.css`,
  `tools/build.mjs`, `package.json`, `README.md`

## Context

The Nodes tab (ADR 0006) drew each node's CPU, network, disk IO and space as small
SVG lines with no axes and no values: you couldn't tell what a value was at a point
in time.

## Decision

Each node is a full-width card with four charts drawn by uPlot (the only new
dependency; small, no dependencies of its own): CPU, network in and out, disk read
and write, memory and disk used. Each has a time axis in ms and a value axis in its
unit. The charts of a query share one cursor: hovering a time shows every series'
value at that time on every node's charts. Both engines use it.

## Design

- `charts.ts` (no DOM, unit-tested) makes each chart's data from the node's series:
  times, values in the chart's unit, and value axes shared by every node (memory and
  disk scaled to the largest node's capacity).
- `nodes.tsx` draws it in one `Chart` component: stepped lines, a dashed line at the
  step shown, and uPlot's cursor sync with `cursor.y` off (no horizontal line) and
  `cursor.dataIdx` choosing the value that holds at the time under the pointer.
- Every node's charts share one time axis, to the latest step's time, so stepping
  through a query fills them in.

## Consequences

- Values at a point in time can be read and compared across nodes.
- Colors are read from the theme when a chart is made: a change of system theme shows
  at the next redraw.
- `npm ci` is needed after pulling this change.

## Alternatives considered

- **D3:** more to learn and more code for the same line charts.
- **Keep hand-made SVG and add axes and a cursor:** more code to keep than a small
  library that does exactly this.
