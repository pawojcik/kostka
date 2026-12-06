# Learnings

### rewritePlan descends into the node its function returns

- **Kind:** gotcha
- **Seen:** 2026-12-06 (01)
- **Evidence:** 01 round 1 report.
- **Do:** a rule that adds a node above another (a Filter over a Scan) matches the
  parent that already holds it, not the child: `rewritePlan` visits the children of
  what `fn` returns, so wrapping the child recurses forever.

### The worktree guard refuses heredocs with `${` and git mixed with `$(...)`

- **Kind:** gotcha
- **Seen:** 2026-12-06 (01)
- **Evidence:** 01 round 1 report; the Log write to the main checkout was refused too.
- **Do:** put scripts in a file under the worktree's `.cache/` and run it; run git
  commands on their own.

### A plan's claim about what the cost model charges must be checked in the code

- **Kind:** planning
- **Seen:** 2026-12-06 (02)
- **Evidence:** 02 round 1: the spec said the nested loop charges every pair; it
  charged nothing per pair, so the cost model had to change and the golden fixture
  with it.
- **Do:** before a plan states how a change shows in simulated time, read how the
  operators involved charge `COST` today, and say in the task when the golden
  fixture will change.

### Edited paragraphs keep a short line in the middle

- **Kind:** review
- **Seen:** 2026-12-06 (02)
- **Evidence:** 02 round 1, finding 1 (api.ts header, README).
- **Do:** after editing a paragraph or comment, rewrap the whole of it; a line far
  shorter than its neighbours in the middle of a paragraph is a missed rewrap.

### A test computes its expected value with the function it tests

- **Kind:** review
- **Seen:** 2026-12-06 (02)
- **Evidence:** 02 round 1, finding 2 (`searchCost`).
- **Do:** a new helper's test asserts literal values for each branch (0, 1, a power
  of two), not values computed by the helper itself.

### File pruning reads only literals of the column's own type

- **Kind:** gotcha
- **Seen:** 2026-12-06 (03)
- **Evidence:** 03 round 1 report: `ts >= date 'X'` arrives as an implicit Cast, which
  `canSkip` can't read; an empty range isn't seen as empty conjunct by conjunct.
- **Do:** a rule that writes predicates for file pruning writes `column op literal`
  with the literal in the column's type; a range that keeps no row is written as a
  conjunct pruning can read on its own.

### A tutorial's checks cost per query, not per row

- **Kind:** gotcha
- **Seen:** 2026-12-06 (03)
- **Evidence:** 03 round 1 report: 35 cases × 4 query runs ≈ 5 s on the Pi; compile
  about 10 ms and a run 40-90 ms each; `cpu: "model"` and one node change little.
- **Do:** keep a tutorial's checks to few queries over few small files, and time the
  test file alone before choosing which broken copies the local tier keeps.

### A project that adds tutorials pushes the local tier over a minute

- **Kind:** planning
- **Seen:** 2026-12-06 (05)
- **Evidence:** after 03, `npm test` took 59-76 s; the last project needed the same ad
  hoc task.
- **Do:** a plan that adds a tutorial or a test file with many queries includes, in
  that task, the local tier's budget: time `npm test` before and after, and keep it
  under a minute with `pick`.

### join_reorder can turn an inner join around and move a column to the build side

- **Kind:** gotcha
- **Seen:** 2026-12-06 (04)
- **Evidence:** 04 round 1 report: a filtered inner range join was swapped, so the
  strategy no longer applied; checks that filter the probe side use left joins.
- **Do:** a check or example that expects a join's sides as written either uses a
  left join or asserts the plan's sides first.

### Compare simulated join times with `io: "none"`

- **Kind:** gotcha
- **Seen:** 2026-12-06 (04)
- **Evidence:** 04 round 1 report: under the default cloud IO a small join's time is
  mostly read latency.
- **Do:** a test that compares the simulated time of two plans of a small query sets
  `io: "none"` (and `cpu: "model"`), so the difference it checks is the work.

### The Pi's test time follows free memory and heat more than the work

- **Kind:** gotcha
- **Seen:** 2026-12-06 (05)
- **Evidence:** 05 round 1 report: cutting 18% of the work moved `npm test` from
  60-65 s to 56-59 s at first; the soft temperature limit was active. Summing the
  tests' `duration_ms` in one process (`--test-isolation=none`) measures the work.
- **Do:** measure a change to the local tier by the summed test durations, then
  confirm with 3 runs of `npm test`; load shared data (`loadSample`, 0.56 s) once per
  file where the tests only query it.
