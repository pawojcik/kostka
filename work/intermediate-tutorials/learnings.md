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
