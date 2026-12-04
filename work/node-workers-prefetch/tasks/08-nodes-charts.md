---
id: 08-nodes-charts
status: approved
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

### Round 1: implementation (2026-12-04)

Commits: 20f5a6b (the change), 94a2f37 (a rounding test that can fail). CI of
94a2f37: https://github.com/pawojcik/kostka/actions/runs/47333467752.

Design:

- `charts.ts` keeps the data side, now for uPlot: `nodeCharts(nodes, end_ms,
  shown_ms, scaleTo)` gives each node's four `ChartData` (times in ms, lines with
  values in the chart's unit, value axes `ChartScale` with unit and top, `end_ms`,
  `shown_ms`, `spans`, `bucket_ms`). A point per span at its start, one more at the
  end of the last span with the last value again (uPlot's stepped path, `align: 1`),
  and a point with no value at `end_ms` when the series end earlier (an earlier
  step). `pointAt(chart, t)` is the point whose value holds at time t (uPlot's
  `cursor.dataIdx`, so the legend shows the span under the pointer, and nothing
  past the step shown). `chartValues` asserts (`internal`) that a series fits its
  times. The SVG helpers (`timeX`, `valueY`, `seriesPoints`, `svgPoints`) are gone.
- Units: CPU in % (top 100), network and disk IO in MB/s (top: the highest on any
  node, as before), memory and disk in MB, each on its own axis (memory left, disk
  right). Departure: memory and disk were scaled to the node's own capacity; they
  are now scaled to the largest capacity of any node, so the scale is shared across
  nodes as the task asks (the same when every node has the same capacity, as now).
- `nodes.tsx`: one `Chart` component makes a uPlot from a `ChartData` (made again
  when the memoized data changes, resized by a ResizeObserver); colors come from the
  CSS variables, so both themes work; the step's line is a dashed line drawn in a
  `draw` hook; the cursor is synced by time under `nodes-<query key>`, with no
  horizontal line (a height means nothing on another chart), and a solid cursor line
  apart from the step's dashed one. Tick values are written en-US (the browser's
  locale wrote 2,5).
- Cards are full width (`.ngrid` a column), the four charts two by two (one column
  under 760 px), each 180 px high with its legend under it.
- uPlot 1.6.32 (2025-03-14) pinned in `package.json`; `tools/build.mjs` puts its
  `uPlot.min.css` before `style.css` in `docs/style.css`.
- README (dependencies; the Nodes tab), the Spark tutorial's CPU step (the axes and
  pointing at a chart).

Criteria:

1. Headless Chromium, users/orders sample, revenue per city, kostka, 2 nodes ×
   1 core, split 256, cost model, three Waves: two cards of 1323 px each (the full
   width of the panel), each with CPU (% axis 0-100), Network and Disk IO (MB/s
   axes), Memory and disk used (MB left, MB right), all with a "time (ms)" axis from
   0 to 17. Screenshots (scratchpad
   `/tmp/claude-1000/-home-pwojcik-kostka/b8c60ee9-ac0e-4f0e-9a00-cb901592c61e/scratchpad/`):
   `nodes-hover-light.png`, `nodes-hover-dark.png` (dark theme, by CDP's emulated
   prefers-color-scheme), `nodes-narrow.png` (390 px wide: one chart per row, no
   horizontal scroll, scrollWidth 375).
2. CDP `Input.dispatchMouseEvent` mouseMoved at 65% of node 0's CPU plot, then the
   text of every `.u-legend`: all 8 legends (2 nodes × 4 charts) read "time 11 ms",
   with values (node 0: CPU 100%, in 12.0 MB/s, out 53.6 MB/s, memory 131.1 KB;
   node 1: CPU 0%, in 53.6 MB/s, out 0 B/s). Moved to another x: all 8 read
   "time 5.90 ms". At step 7 of 18 (5.06 ms), pointing at 11 ms: every value reads
   "—" (past the step shown), and the series stop at the dashed line
   (`nodes-earlier.png`).
3. `test/ui/charts.test.ts` (18 tests): times and values (the repeated last value,
   the null at `end_ms`, rounding, no time passed, a series that does not fit),
   `pointAt` (in a span, a span's start, the end of the last span, past the series,
   outside the axis, no spans), and `nodeCharts` (same times and step's line on every
   chart; CPU in %; network and disk IO in MB/s to the highest on any node; memory
   and disk in MB on two axes to the largest capacity; an earlier step's series end
   at the step shown on the latest step's scale; scale-only series). Broken on
   purpose, each failed a test: the rounding tolerance in `chartTimes`; the clamp to
   the last span in `pointAt`; memory scaled to one node's capacity.
4. Both engines in headless Chromium: the Spark-style query (the tutorial's, run to
   the end) shows the same cards, and pointing gives all 8 legends at 1.12 s
   (`nodes-spark.png`). Tutorials walked through by a CDP driver that reads the
   ring's target at each step: "Spark-style" steps 24-32 ring `sub-nodes`, `ncpu-0`,
   `nnet-0`, `history`, `ncpu-0`, `stop-1`, `ncard-1`; "A worker fails" steps 8-10
   and 20-21 ring `sub-nodes`, `stop-1`, `ncard-1`, `stop-0..2`, and the tutorial
   ends at "The query failed". Every Nodes step found its target.
5. Type check clean; `npm run test:changed -- main` 459 of 459 passed;
   `npm run lint:prose -- main` clean; `npm run build` succeeds. CI: run above.

Gotchas:

- `npm install` in a worktree replaced the `node_modules` symlink with a real
  directory, and the main checkout's `node_modules` has no uPlot: after the merge,
  run `npm install` (or `npm ci`) in the main checkout before building.
- uPlot's cursor sync also moves a horizontal line on every other chart (by
  relative height) unless `cursor.y` is false; and its legend shows the nearest
  point's value unless `cursor.dataIdx` says which point holds at that time.
- The worktree guard refuses heredocs and `$(...)` in a command line: put CDP
  scripts in files (a `file:` step in the driver).

### Round 1: review of 20f5a6b..94a2f37 (2026-12-04)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47333467752 on 94a2f37:
passed

Checks run in the worktree: the type check is clean; `npm run build` succeeds;
`npm run test:changed -- main` passed 459 of 459; `npm run lint:prose -- main` is
clean.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | full-width cards, time axis in ms, value axis in its unit | Met, not tested | ran in headless Chromium myself (kostka, 2 nodes × 1 core, split 256, cost model, revenue per city, run to the end): one card per node across the panel; CPU % 0-100, Network and Disk IO MB/s, Memory and disk used MB left and MB right, "time (ms)" 0-20 on every chart. A test isn't practical: it is how uPlot draws in a browser. |
| 2 | pointing at a time shows every series' value on every chart, every node | Met, not tested | CDP mouse move at 65% of node 0's CPU plot: all 8 legends read "time 13 ms" with values (node 0: in 12.0 MB/s, memory 131.5 KB; node 1: memory 81.6 KB). No horizontal cursor line (0 `.u-cursor-y`), the cursor line is solid. The logic behind it (`pointAt`) is tested. |
| 3 | series and scales given to uPlot are what `charts.ts` computes | Met, tested | `test/ui/charts.test.ts`: "every chart has the same times, to the end of the time axis, and the step's line", "network and disk IO are in MB/s, to the highest value on any node", "memory and disk used are in MB, each on its own axis, to the largest capacity", "an earlier step's series end at the step shown, on the latest step's axis and scales", the `pointAt` tests |
| 4 | both engines; tutorials reach their Nodes targets | Met, not tested | Spark-style run of the same query, myself: all 8 legends read "time 15 ms" (node 0: CPU 87%, out 9.5 MB/s, disk 248.1 KB). The `data-tour` ids `nodes`, `ncard-N`, `ncpu-N`, `nnet-N` are unchanged in `nodes.tsx`; the tutorial walk-through is the implementor's (not repeated). |
| 5 | type check, tests, build, CI | Met, tested | the checks above; CI run above |

#### Domain concepts

No domain layer is touched: the change is in the workbench (`src/ui/`).

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `ChartData`, `ChartLine`, `ChartScale` (`charts.ts`) | added | ✓ (header) | ✓ typed, readonly | ✓ |
| `chartTimes`, `chartValues`, `pointAt` | added | ✓ | ✓ (`chartValues` asserts with `internal`) | ✓ |
| `nodeCharts` | changed (no pixel sizes; `shown_ms`; units; memory and disk to the largest capacity) | ✓ | ✓ | ✓ |
| `Chart` (`nodes.tsx`) | changed (uPlot) | ✓ (header) | n/a (view) | browser |

#### Findings

1. **Should fix**: `tools/build.mjs:4`
   - **What:** the edited header comment has a 130-character line ("change;
     `--serve` also serves docs/ on http://…"). `lint:prose` does not check `.mjs`
     files, so it passed.
   - **Why:** LEARNINGS, "Edited paragraphs are left wrapped badly": rewrap the whole
     comment to the file's width after an edit.
   - **Do:** rewrap lines 1-4 of the comment to the width of the rest of the file
     (about 90 columns), and read `git diff` for the result.
2. **Note**: the Log's screenshots (`nodes-hover-light.png`, `nodes-hover-dark.png`)
   show a dashed horizontal line at 50 on the CPU and Network charts and a dashed
   cursor line, which the Log says the code does not have. The built code at
   94a2f37 has neither (checked above), so those screenshots were taken from an
   older bundle. Nothing to change in the code; say so if the screenshots are kept
   as evidence.
3. **Note**: `src/ui/app/nodes.tsx:77-79` (`chartOptions`) reads the theme's
   colors once, when a chart is made. If the system theme changes while the Nodes
   tab is open, the charts keep the old colors until the step shown changes. Fine
   for now; a `matchMedia("(prefers-color-scheme: dark)")` listener that remakes
   the charts would fix it if it matters.

### Round 2: answers to review 1

Commit 5f9d759. CI: https://github.com/pawojcik/kostka/actions/runs/47336551372.

1. **Should fix** (build.mjs's 130-column header line): the comment is rewrapped
   to 90 columns. Why `lint:prose` passed it: `.mjs` files were already checked, but
   any comment line with a URL was skipped as "can't be wrapped", even with words
   around a short URL. Now (`tools/prose-width.ts`, `wrappable`) a line is skipped
   only when it is one word, or when its longest word (a URL, a path) doesn't fit on
   a line of its own after the line's indentation and markers. Any other long line
   is checked, URL or not. `.js` files are checked like `.ts` too, as the
   orchestrator asked. Tests in `test/tools/prose-width.test.ts`: "a long comment
   with a URL that fits on a line of its own fails: the words around it can move"
   (the build.mjs case, and Markdown); "a comment of one word, or whose URL can't fit
   on a line of its own, passes"; "comments in .js files are checked like .ts". The
   Markdown test of skipped lines now uses a URL longer than the width. With the
   longest-word rule removed (every line with a space checked as before, URL lines
   included), 2 tests fail. The README's "Prose line width" paragraph and the file's
   header say the new rule. `npm run lint:prose -- main` is clean on the branch.
   No other line in the diff had the same problem: lint now checks the URL lines too,
   and passes.
2. **Note** (screenshots): right. `nodes-hover-light.png` and `nodes-hover-dark.png`
   were taken before I set `cursor.y: false` and made the cursor line solid, so they
   show the horizontal line and the dashed cursor. `nodes-earlier.png`,
   `nodes-spark.png` and `nodes-narrow.png` were taken after both changes. The
   legend readings for criterion 2 hold for the final code, as the reviewer saw.
3. **Note** (colors read once): not changed. A chart is made again whenever the
   step shown changes, and a change of system theme while the tab is open is rare
   in this workbench. A `matchMedia` listener would add state for that case alone.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 12:49 | 38 | 205k |
| 1 | review | 2026-12-04 13:27 | 11 | 118k |
| 2 | implement (fixes) | 2026-12-04 13:39 | 7 | 24k |
