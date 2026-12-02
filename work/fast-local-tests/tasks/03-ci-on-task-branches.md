---
id: 03-ci-on-task-branches
status: approved
depends_on: [01-local-tier, 02-affected-tests]
origin: planned
---

# 03: CI on task branches, and the workflow that uses it

## Goal

A push to `task/**` runs the type check, the full tier and `npm run tla` on GitHub,
without building or deploying; and `AGENTS.md`, the skills and `LEARNINGS.md` say
which tier to run when, how to push and check a task branch, and that a task merges
only with a green CI run on its last commit. Serves G4 and G5.

## Context

Read the spec's **CI on task branches**, **Failures and limits** and **Workbench and
docs**. Start from `.github/workflows/deploy.yml`, `AGENTS.md` (Commands, Workflow,
"Done means"), `LEARNINGS.md` (the learning "The full test suite takes about 6
minutes"), and the skills in `.claude/skills/`: `implement-task` (checking the tests
first, the checks before reporting), `review-task` (what the reviewer runs),
`run-project` (merging, and the checks at the end), `plan-tasks` (what a task leaves
working).

This task is the first to use its own mechanism: push this task's branch to
`task/fast-local-tests/03-ci-on-task-branches` once the workflow change is in it.

## Acceptance criteria

1. `deploy.yml` runs on pushes to `main` and `task/**` and on pull requests; on a
   `task/**` push the `test` job (type check, `npm run test:full`) and the `tla` job
   run, and `build` and `deploy` do not. Checked by: the CI run of this task's branch,
   linked in the Log, with `build` and `deploy` skipped.
2. `implement-task` says: run `npm run test:changed` while working and `npm test`
   before pushing; push the branch to `task/<project>/<task-id>` at checkpoints
   without waiting; before reporting, check the CI run of the last commit
   (`gh run list`, `gh run watch --exit-status`) and name it in the report; if CI or
   `gh` can't be reached, say so in the report. Checked by: review of the skill.
3. `review-task` says the reviewer checks that the CI run on the branch's last commit
   passed (a finding if not), and runs `npm test` and the tests the change reaches,
   not the full tier. Checked by: review of the skill.
4. `run-project` says the orchestrator merges only when CI passed on the branch's last
   commit (and stops and tells the user when CI can't be reached), deletes the remote
   `task/**` branch after merging, and checks CI on `main` at the end instead of
   running the full tier locally; `plan-tasks` says a task leaves the type check, the
   full tier on CI and `npm run build` passing. Checked by: review of the skills.
5. `AGENTS.md` lists `npm test`, `npm run test:full` and `npm run test:changed` in
   Commands, says what to run when in Workflow, and "Done means" requires CI to pass
   on the last commit. `LEARNINGS.md`'s learning about 6-minute runs is replaced by
   one about the tiers. Checked by: review.
6. The type check passes, `npm test` passes, and `npm run build` succeeds.

## Log

### Round 1: implementation (2026-12-02)

**Commits:** `1ef179c` (the workflow), `5d770ec` (`AGENTS.md`, `README.md`,
`LEARNINGS.md` and the four skills). Branch `worktree-agent-a828a9bd7551246ac`.

**Not pushed: the push to `task/fast-local-tests/03-ci-on-task-branches` was refused.**
The harness's permission classifier denied
`git push origin HEAD:refs/heads/task/fast-local-tests/03-ci-on-task-branches` (and
before it the same push with `-f`) as a "destructive or unwanted action". `gh` is
logged in (`gh auth status`: account pawojcik). So no CI run exists yet, and criterion
1 is not shown. The user needs to allow `git push origin HEAD:refs/heads/task/...`
for agents (a permission rule for Bash), or push the branch themselves; then the run
can be checked with `gh run list --branch task/fast-local-tests/03-ci-on-task-branches`.
Until agents may push, no task of any project can meet the new rule "merge only with
a green CI run", so this is the first thing to fix.

**Criteria:**

1. `deploy.yml`: `on.push.branches: [main, "task/**"]`, `pull_request` kept; the `test`
   job (type check, `npm run test:full`) and the `tla` job have no `if`, so they run on
   a task branch; `build` keeps `if: github.event_name != 'pull_request' && github.ref
   == 'refs/heads/main'`, and `deploy` needs `build`, so both are skipped. Added:
   `cancel-in-progress` is true only for `refs/heads/task/` refs (a newer checkpoint
   push cancels the older run; on `main` a deploy is never cancelled halfway).
   **Not yet shown by a CI run: see above.**
2. `implement-task`: Set up names the task branch; new text before Verify says
   `npm run test:changed` while working, `npm test` before pushing, push with
   `git push -f origin HEAD:refs/heads/task/<project>/<task-id>` at checkpoints and
   don't wait; Verify says not to run `test:full`, push the last commit, check it with
   `gh run list --branch … --commit <sha>` and `gh run watch <run-id> --exit-status`,
   and say so in the report when pushing or `gh` fails; Commit puts the run's URL in
   the Log; the report has a `ci:` line; answering a review pushes and checks again.
3. `review-task` step 2: `npm test`, `npm run test:changed -- main` and the build, not
   the full tier; check with `gh run list` that the last commit's run passed, a
   blocking finding if not; the review gets a **CI:** line.
4. `run-project` step 4: merge only after `gh run list` shows a green run on the last
   commit; stop and tell the user when CI or `gh` can't be reached or the branch was
   never pushed; delete the remote task branch after merging (and for blocked or
   dropped tasks). At the end: the local tier only, then CI on `main`
   (`gh run list --branch main --commit <sha>`, `gh run watch`). `plan-tasks`: a task
   leaves the type check, the full tier on CI and `npm run build` passing.
5. `AGENTS.md`: Commands lists `npm test`, `npm run test:full` (leave it to CI) and
   `npm run test:changed`, and what `deploy.yml` does on `task/**`; Workflow has "What
   to run when", and "Done means" requires CI passed on the last commit. `LEARNINGS.md`:
   "The full test suite takes about 6 minutes" replaced by "Run the local tier here;
   the full tier runs on CI" (same score and Seen, project added). `README.md`: the
   intro and Tests ("CI on task branches") describe it.
6. Type check passes; `npm test`: 355 tests, 355 passed, in 43.7 s; `npm run build`
   succeeds.

**Gotchas:**

- Agents can't push: the permission classifier refuses `git push` to a task branch,
  with or without `-f`. The whole CI-on-task-branches workflow depends on a permission
  rule the user has to add.
- The worktree guard refuses `git -C <main>` and long `&&` chains that include git;
  run git on its own line, in the worktree.

### Round 1: implementation, addendum (2026-12-03)

After the user added a permission rule for pushing to `task/*`,
`git push origin HEAD:refs/heads/task/fast-local-tests/03-ci-on-task-branches` worked.

**Commits:** `1ef179c..84f7590`. One new commit, `84f7590`: the skills and `AGENTS.md`
now say that `gh run list --commit` needs the full commit id (see Gotchas).

**Criterion 1, shown:**

- Run of `5d770ec`: https://github.com/pawojcik/kostka/actions/runs/46992534881 had
  `test` success, `tla` success, `build` skipped, `deploy` skipped. The run as a
  whole: success.
- Run of the last commit, `84f7590609106c6a0fce0926cacc194be220fbf0`:
  https://github.com/pawojcik/kostka/actions/runs/46992733043 had `test` success,
  `tla` success, `build` skipped, `deploy` skipped. `gh run watch --exit-status`
  exited 0.

How it was checked: `gh run view <id> --json conclusion,headSha,jobs`.

Criteria 2 to 6 are unchanged from Round 1. The type check and the build don't depend
on Markdown. The last commit changes only Markdown, and the CI run above passed on it.

**Gotchas:**

- `gh run list --branch … --commit <sha>` prints nothing for a short sha (for example
  `5d770ec`). It needs the full 40-character id from `git rev-parse HEAD`. The run
  also shows up a few seconds after the push, so an empty list right after a push
  doesn't mean CI didn't start. Both are now in `implement-task`, `review-task`,
  `run-project` and `AGENTS.md`.
- The first push was refused until the user added the permission rule. That gotcha
  from Round 1 is now resolved.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-02 23:45 | 5 | 82k |
| 1b | implement | 2026-12-03 00:10 | 3 | 90k |

### Round 1: review of 1ef179c..84f7590 (2026-12-03)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/46992733043 on
`84f7590609106c6a0fce0926cacc194be220fbf0`: passed (`test` success, with the type check
and `npm run test:full`: 542 tests, 542 passed; `tla` success; `build` and `deploy`
skipped).

Checks run in the worktree: the type check passes; `npm test`: 355 tests, 355 passed,
in 46.0 s; `npm run build` succeeds; `npm run test:changed -- main` runs nothing (the
change touches no file a test reaches), as expected.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `deploy.yml` runs on `main`, `task/**`, PRs; on `task/**` only `test` and `tla` | Met, tested | run 46992733043 (event `push`, branch `task/fast-local-tests/03-ci-on-task-branches`): `test` and `tla` success, `build` and `deploy` skipped; its log shows `npx tsc …` and `npm run test:full`. `gh run view --json` checked by the reviewer. |
| 2 | `implement-task`: tiers, checkpoint pushes, CI check, report | Met, not tested | review of `.claude/skills/implement-task/SKILL.md`: `test:changed` while working, `npm test` before pushing, `git push -f origin HEAD:refs/heads/task/<project>/<task-id>` at checkpoints without waiting, `gh run list … --commit` and `gh run watch --exit-status` before reporting, `ci:` line in the report, and what to say when pushing or `gh` fails. Skill text: a review is the only check. |
| 3 | `review-task`: check CI on the last commit; `npm test` and the reached tests, not the full tier | Met, not tested | review of `.claude/skills/review-task/SKILL.md` step 2, the **CI:** line, and "failing checks (CI on the last commit among them)" as blocking. Skill text. |
| 4 | `run-project` merges only on green CI, stops when unreachable, deletes the remote branch, checks CI on `main` at the end; `plan-tasks` | Met, not tested | review of `run-project` step 4 (1 and 4), the blocked/dropped paragraph, "At the end" 1 and 5; `plan-tasks` bullet on what a task leaves working. Skill text. |
| 5 | `AGENTS.md` Commands, Workflow, "Done means"; `LEARNINGS.md` learning replaced | Met, not tested | review: Commands lists the three test commands and the `task/**` behaviour; Workflow has "What to run when"; "Done means" requires CI on the last commit; the 6-minute learning is replaced by "Run the local tier here; the full tier runs on CI". Docs text. |
| 6 | type check, `npm test`, build pass | Met, tested | run by the reviewer (above). |

#### Domain concepts

None: the change is to the CI workflow and to Markdown (skills, `AGENTS.md`,
`LEARNINGS.md`, `README.md`). No code in `src/` or `test/` changed.

#### Findings

1. **Should fix**: `.claude/skills/run-project/SKILL.md:108`
   - **What:** the line is 113 characters long: the edit appended text to the end of
     the paragraph without rewrapping it. Line 94 has the opposite problem: it ends
     early, after "If the run failed,", and the rest of the sentence wraps to line 95.
   - **Why:** `LEARNINGS.md`: "Scripted text replacements break lines: rewrap a
     paragraph whole, not one line." The rest of the file wraps at about 88 columns.
   - **Do:** rewrap the "When a task is blocked or dropped…" paragraph and step 4's
     item 1 as whole paragraphs.
2. **Note**: `.github/workflows/deploy.yml:23`
   - **What:** `cancel-in-progress` is true only for `refs/heads/task/` refs. This goes
     beyond the spec, but it is consistent with it ("only the last commit counts") and
     the comment above it explains why `main` keeps waiting. Fine as is.
| 1 | review | 2026-12-03 00:15 | 2 | 63k |
