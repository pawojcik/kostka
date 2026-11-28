---
name: fold-learnings
description: Fold a finished kostka project's learnings (work/<name>/learnings.md) into the global LEARNINGS.md, ranked by how often and how recently each was seen, keeping only the top 20, and promoting a group of learnings that generalizes into a principle in AGENTS.md. Use at the end of run-project, or when the user asks to fold or merge a project's learnings.
---

# Fold a project's learnings

The input is `work/<name>/learnings.md` of a finished project. The result is
`LEARNINGS.md` (next to `AGENTS.md`) with at most 20 learnings, ranked, and possibly a
new principle in `AGENTS.md`. No one approves it: write it, and say what changed in
your report.

Read only `AGENTS.md`, `LEARNINGS.md` and this project's `learnings.md`.

## 1. Match

For each project learning, find the global learning that says the same thing in other
words. If there is one, merge them: keep the clearer wording and **Do**, add the
project's dates to **Seen**, and add the project to **Projects**. If not, add it as a
new global learning.

Rewrite any project-specific wording as general advice: no task numbers, no names that
only this project used.

## 2. Rank

Each date on a learning's **Seen** line counts once for each task it lists. A
learning's score is the sum, over all its occurrences, of `0.5 ^ (age in days / 90)`:
an occurrence today counts 1, one three months old counts 0.5. So a learning seen
often and recently ranks first.

Compute the scores for today, sort by score (highest first), and keep the top 20.
Delete the rest.

## 3. Promote

Look for a group of two or more learnings that one general rule covers: the same
cause seen in different forms. For example, "assert the rows, not that the query
runs" and "a recovery test checks the result, not only that it finished" are both
"a test asserts the outcome it names".

For each such group:

- Add the rule to `AGENTS.md`, in the section it belongs to (usually Principles or
  Code and tests), as one short bullet in the file's style. Keep `AGENTS.md` short:
  if an existing bullet nearly says it, sharpen that bullet instead.
- Remove the group's learnings from `LEARNINGS.md`.

Promote only what is general and lasting, not a fix for one module.

## 4. Write LEARNINGS.md

Keep the header, then the learnings in rank order:

```markdown
### Tests assert that the code runs, not the outcome

- **Kind:** review | gotcha | planning
- **Score:** 2.71 (YYYY-MM-DD)
- **Seen:** 2026-11-28 ×2, 2026-11-29
- **Projects:** spark-engine, broadcast-join
- **Do:** each criterion's test asserts the rows, the plan or the event it names.
```

## 5. Report

In a few lines: the learnings added, merged and dropped, and any principle promoted to
`AGENTS.md`, quoted.
