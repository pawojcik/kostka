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
