# 0006: Every node records its metrics; the workbench shows them on a Nodes tab

- **Status:** Accepted (2026-11-29); the charts superseded by 0011
- **Project:** `work/nodes-as-machines/spec.md`
- **Affects:** `src/cluster/metrics.ts`, `src/cluster/node.ts`, `src/cluster/loop.ts`,
  `src/cluster/account.ts`, `src/ui/app/nodes.tsx`, `src/ui/app/charts.ts`,
  `src/ui/app/runners.ts`, `src/ui/app/engines/kostka/workers.tsx`,
  `src/ui/app/engines/spark/executors.tsx`

## Context

Before, the workbench showed each node's totals on the engine's tabs (Workers,
Executors), mixed with the engine's runners, and nothing over time. With nodes as
machines (ADR 0003) and several runners per node (ADR 0005), the machine's use over
time is what shows whether a query is waiting for CPU, the network or the disk.

## Decision

Each node records every piece of work booked on it and every change of its accounts,
with the step the history was recording then. The history adds each node's series to
its frame in every engine's state, so no engine computes them. A shared **Nodes**
tab, the same for every engine, draws them as charts; the engines' tabs show only
their runners, each with the node it is on.

## Design

```mermaid
flowchart LR
  T["Thread / Unit: book()"] --> ML[MetricsLog of the node]
  AC["Account: onChange"] --> ML
  H["History: recording(step)"] --> ML
  ML -- "series(at, 120, until, cores)" --> F["NodeFrame.metrics in state(at)"]
  F --> CH["charts.ts: points, scales"] --> NT["Nodes tab: 4 charts per node"]
```

- **`MetricsLog`** (`metrics.ts`): `series(at, buckets, until, cores)` cuts the time
  from 0 to the execution's elapsed time into 120 equal spans, counting only what was
  recorded up to step `at`: CPU (busy cores of all cores), network in and out, disk
  read and write (bytes per second), and memory and disk used (the highest in the
  span). The series are exact: a piece of work spreads its bytes evenly over its
  time, so the sums equal the node's counters, and the highest memory value is the
  account's peak.
- **Stamping account changes:** a change made by a unit happens at that unit's time
  on its thread (`Thread.runningAt`); one made outside a unit happens at the loop's
  time. A change is never stamped before the one before it on the same account.
- **A stopped node** did nothing after its stop at *t*: from the step of the stop
  on, its series leave out work after *t* (a piece spanning *t* keeps its part before
  it) and the accounts drop to 0 at *t*. Earlier steps keep what they showed. A
  transfer from it that ends after *t* stays whole on the reader's node.
- **The Nodes tab** (`nodes.tsx`, `charts.ts`): a card per node with its status,
  cores, memory and disk and their peaks, the engine's threads on it, its bytes, the
  Stop button, and four charts on one time axis (to the latest step's time) with a
  line at the shown step. CPU, memory and disk are scaled to capacity; network and
  disk IO to the highest value on any node.
- **The engines' tabs:** a runner's time by category comes from its own units
  (`timeByRunner`, `runners.ts`, shared by Workers and Executors), and a chip names
  its node or says it is gone.

## Consequences

- Charts are tested as numbers in `test/ui/` without a browser; the series are
  tested in `test/cluster/` and against both engines in `test/execution/`.
- The state grows by 120 × 7 numbers per node per step shown.
- A gone node's card numbers (clock, peaks, bytes) still count work its units did
  ahead of the stop, while its charts are flat from the stop.

## Alternatives considered

- **Metrics as samples at each step:** steps are uneven in time and units overlap,
  so the charts would be wrong between steps.
- **A charting library:** a new dependency for four simple charts; SVG is enough.
