---
id: 03-ci-on-task-branches
status: in-progress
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

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
