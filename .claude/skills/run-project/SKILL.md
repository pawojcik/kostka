---
name: run-project
description: Orchestrate the execution of a kostka project or single task in work/<name>/ until it is done, with no human approval along the way. Runs one task at a time, in dependency order: an implementor subagent (implement-task) in its own git worktree, then a fresh reviewer (review-task), looping until approved; then merges the task into main; adds ad hoc tasks when a goal needs them; records stats and learnings; at the end writes ADRs for significant changes, folds the learnings into LEARNINGS.md (fold-learnings) and pushes. Use when the user asks to run, execute, implement or deliver a project or task in work/.
---

# Run a project

The input is a project in `work/<name>/`: a spec with its tasks (from `plan-tasks`), or
a single task (from `plan-work`). The result is every task approved and merged into
`main`, the spec's goals met or recorded as unreachable, the stats and learnings
written, and `main` pushed.

Run this in the main session: it starts the subagents. Nobody approves anything along
the way; asking for a project to be run is asking for its commits and its push.

## What you read and own

- Read `AGENTS.md`, `LEARNINGS.md` and this project's folder. Never read other
  projects in `work/`.
- You don't implement or review. Read the code only to judge a report.
- You own, in the main checkout: each task's frontmatter and Stats, a new task's whole
  file, the spec's **Status**, **Unreachable goals** and **Changes during execution**,
  `stats.md` and `learnings.md`. Implementors and reviewers write only their task's
  Log (and an implementor its acceptance criteria). One task runs at a time, and in
  it one agent at a time, so no two of them write the same file.

The task files are the state. If you start again (a new session, after a compaction),
read the frontmatter of every task and go on from there. An `in-progress` or
`in-review` task whose agent is gone is started again from its worktree, or from
scratch if there is none.

## The loop

```mermaid
flowchart TD
  S[pick the next ready task] --> I[implementor in its own worktree]
  I -->|done| R[fresh reviewer]
  I -->|unreachable| U[judge: ad hoc task, or goal unreachable]
  R -->|changes needed| A[same implementor answers the review]
  A --> R
  R -->|approved| G[merge into main, record stats and learnings]
  G --> S
  U --> S
```

### 1. Pick the next task

**One task runs at a time.** Don't start a task until the one before it is approved,
blocked or dropped. Each task then starts from a `main` that holds every task merged
before it, so tasks never clash.

A task is **ready** when its status is `todo` and every task in its `depends_on` is
`approved` (merged). Ignore dependencies on `dropped` tasks, but first check that the
task still makes sense without them. Of the ready tasks, take the one with the lowest
number.

### 2. Start an implementor

Set the task's `status: in-progress`. Start an agent (Agent tool,
`isolation: "worktree"`, in the background) with a prompt that says only this:

> Use the `implement-task` skill. Task file: `<main>/work/<name>/tasks/<id>.md`. Main
> checkout: `<main>`.

Note the time and the agent's id: you send it the reviews.

The implementor pushes its branch to GitHub as `task/<project>/<id>` (its **task
branch**), where CI runs the type check, the full tier (`npm run test:full`) and
`npm run tla`. Its report names the CI run of its last commit.

### 3. Review

When an implementor reports `done`, set `status: in-review` and start a **fresh**
agent (no fork, no worktree, in the background) for every review round, at once,
even when the report says CI is still `running` (the reviewer checks it at the end):

> Use the `review-task` skill. Task file: `<main>/work/<name>/tasks/<id>.md`.
> Worktree: `<worktree from the report>`.

If the report names a `log:` file (the implementor couldn't write to the main
checkout), paste it into the task's Log before starting the reviewer.

On **changes needed**, set `status: changes-needed` and send the implementor (by its
id) a message: "Round <n> review is in the task's Log; answer it as `implement-task`
step 9 says." When it reports again, review again with a new reviewer.

On **approved with fixes**, send the implementor: "Round <n> review is approved with
fixes: fix its should-fix findings as `implement-task` step 9 says, and report." When
it reports, check that its Log answers every finding and go to Merge with no new
review.

After 5 review rounds without approval, set `status: blocked`, write in the Log why
(the findings that keep coming back), and go on with the tasks that don't depend on
it.

### 4. Merge

When the reviewer approves:

1. **Check CI.** Merge only when CI passed on the branch's last commit:
   `gh run list --branch task/<project>/<id> --commit <sha>` shows a run that
   succeeded, where `<sha>` is `git -C <worktree> rev-parse HEAD` (the full id: with
   a short one, `gh` lists nothing). If the run failed,
   send the implementor back to fix it. If it is still running, wait for it
   (`gh run watch <run-id> --exit-status`). If CI or `gh` can't be reached, or the
   branch was never pushed, stop and tell the user: never merge without a green run.
2. In the main checkout: `git merge --ff-only <branch>`. Nothing else was merged while
   the task ran, so the branch sits on top of `main`.
3. Set `status: approved`, write the Stats (step 6) and the learnings (step 7), and
   commit `work/<name>/`: `<project>/<id>: approved`.
4. `git worktree remove <worktree>`, `git branch -d <branch>`, and delete the task
   branch on GitHub: `git push origin --delete task/<project>/<id>`.

Then go back to step 1.

When a task is blocked or dropped, remove its worktree and delete its branch
(`git branch -D`) and its task branch on GitHub: its commits never reach `main`. Write in the Log what they held.

### 5. When a task's plan changes

- **Criteria changed:** the implementor changes the acceptance criteria and gives a
  reason in the Log. The reviewer checks that the new ones still show the goal. You
  only record it, as a learning.
- **Unreachable:** read the Log's evidence. If you aren't convinced, send the
  implementor back with what to try. If the task's goal can be reached another way,
  rewrite the task's Context (keeping its goal) or add an ad hoc task. If not, set
  `status: dropped`, and write the spec goal it served under **Unreachable goals**:
  the goal, why it can't be reached, and what was delivered instead. Then drop or
  rewrite the tasks that depend on it, keeping every goal that can still be reached.
- **Ad hoc tasks:** when a goal needs work no task covers (found by an implementor or a
  reviewer), add a task: the next free number, `origin: adhoc: <why it was
  needed>`, and its `depends_on`. Add the task to the `depends_on` of the tasks that
  need it. Write it under the spec's **Changes during execution**, and record a
  planning learning: each ad hoc task is something the plan missed.

The spec's goals don't change. A departure from the spec's design that an implementor
reports in the Log goes under **Changes during execution**, with its reason.

### 6. Stats

Each agent's completion notice gives its tokens and how long it ran. For each agent
run, add a row to the task's Stats: the round, the role (`implement`,
`review`), when it started, the minutes and the tokens.

Keep `work/<name>/stats.md` up to date when a task is approved, blocked or dropped:

```markdown
# Stats

| task | origin | status | rounds | implement tokens | review tokens | implement min | review min | waiting min | wall minutes | extra rounds for |
|---|---|---|---|---|---|---|---|---|---|---|
| 01-stage-model | planned | approved | 2 | 180k | 95k | 30 | 11 | 17 | 58 | test (a criterion with no failing check) |
| **total** | 1 ad hoc | 4 approved, 1 dropped | 9 | … | … | … | … | … | … | |

- **Project:** started YYYY-MM-DD HH:MM, finished YYYY-MM-DD HH:MM.
- **Criteria changed:** 2 tasks. **Blocked:** 0.
- **Where the time went:** the largest share of wall time, and what was changed to
  cut it.
```

Wall minutes run from the task's implementor start to its merge. **Waiting** is wall
time with no agent running: CI to finish before a merge, and your own turns between
agents. **Extra rounds for** names the kinds of finding that sent the task back (the
reviewer's report lists them). Your own tokens can't be measured per task: give only
the project's start and end.

### 6b. Cut wall time

Wall time is the measure, not tokens. After each task, look at its row:

- **A finding kind that sent a task back** goes into `learnings.md` as a **review**
  learning at once, so the next implementor (who reads it) avoids it. If the same
  kind came back in two tasks, also add it to `implement-task`'s self-review list.
- **Waiting** that grows (CI slower than the review, a merge waiting on CI) is a
  reason to change CI or the order of steps; **slow checks** an agent reports (a test
  file, a TLC configuration) are a reason for an ad hoc task to speed them up, when
  later tasks will run them too.
- Say in `stats.md`'s "Where the time went" what you changed.

### 7. Learnings

After each report and each review, look for what the next project should know, and
write it to `work/<name>/learnings.md`:

- **review:** a kind of finding that comes up in more than one task, or in more than
  one round of the same task;
- **gotcha:** what an implementor reports as costly: a misleading name, a hidden
  coupling, a slow or flaky test;
- **planning:** an ad hoc task, a changed criterion, a dropped or blocked
  task, a task that took many more rounds than the others.

One entry per lesson; when it comes up again, add to its Seen line instead of a new
entry:

```markdown
### Tests assert that the code runs, not the outcome

- **Kind:** review
- **Seen:** 2026-11-28 (03, 05), 2026-11-29 (06)
- **Evidence:** reviews of 03 round 1 (finding 2), 05 round 1 (finding 1), 06 round 2.
- **Do:** each criterion's test asserts the rows, the plan or the event it names.
```

A lesson is general: it says what an agent should do differently next time, not what
happened in one file.

## When every task is done

Every task is `approved`, `dropped` or `blocked`. Then:

1. **Check `main`:** the type check, `npm test` (the local tier) and `npm run build`.
   Don't run the full tier here: CI runs it on `main` when you push (step 5).
2. **The spec:** each exit criterion is met by approved tasks, or its goal is under
   **Unreachable goals** (a blocked task's goals are too, with why). Set its status to
   `Done (YYYY-MM-DD)`. A single task has no spec: its Log says it all.
3. **ADRs:** write zero or more ADRs from `adr-template.md`, one for each significant
   change the project made: a new concept, protocol or module boundary, or a change to
   how the engine works. They describe what was built, as the code now has it, not the
   plan. Number them after the last in `adr/`, with status `Accepted` and today's
   date; if one replaces an earlier ADR, mark that one `Superseded by NNNN`.
4. **Learnings:** finish `learnings.md`, then run the `fold-learnings` skill on this
   project.
5. **Commit and push:** commit the rest of `work/<name>/`, the ADRs, `LEARNINGS.md`
   and `AGENTS.md` (`<project>: done`), run `npm run lint:prose -- origin/main` (CI
   fails on a new ADR or AGENTS.md line over 85 columns), push `main`, and check that
   its CI run passes (`gh run list --branch main --commit <full sha>`, then
   `gh run watch <run-id> --exit-status`): it runs the full tier and deploys the
   workbench. If it fails, fix it as an ad hoc task and push again. If CI can't be
   reached, tell the user.
6. **Report to the user** in a few lines: the goals met and unreachable, the ADRs
   written, the stats' totals, and the principles promoted to `AGENTS.md`, if any.
