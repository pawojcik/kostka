---
name: plan-tasks
description: Split a ready kostka project spec (work/<name>/spec.md) into tasks under work/<name>/tasks/, each with one clear goal and falsifiable acceptance criteria, depending on each other as a DAG and numbered in the order they run. Use when the user asks to plan the tasks of a project, after plan-work has written its spec.
---

# Plan the tasks of a project

The input is a project whose `spec.md` has status `Ready`. The result is
`work/<name>/tasks/NN-<slug>.md`, one file per task, that together meet every exit
criterion of the spec. Write no code here.

Read only `AGENTS.md`, `LEARNINGS.md`, this project's folder, and the code and
`README.md` the spec affects. Don't read other projects.

## 1. Find the units of work

Read the spec's design and exit criteria, then the code it affects. A task is a unit
that:

- has **one goal**, stated as what will be true afterwards;
- one agent can implement and one reviewer can judge on its own, as one change that
  leaves `main` working: the type check passes, the full tier passes on CI
  (`npm run test:full` on its task branch), and `npm run build` succeeds;
- is worth a review: not so small that the review costs more than the work.

Cut along the design's seams: a new domain concept and its unit tests, then the code
that uses it, then the workbench view of it. Keep a concept and its tests in the same
task. Keep `README.md` and tutorial updates in the task that changes the behaviour
they describe.

## 2. Order them as a DAG

`depends_on` lists the tasks whose result this task builds on: code it calls, types it
uses, behaviour it extends. Depend only where a task really needs another's result:
that keeps the plan honest about what can change if a task is dropped.

The tasks run one at a time. Number them in the order they should run, an order that
respects the dependencies (`01`, `02`, …), and give each a short kebab-case slug.
The `id` is the file name without `.md`.

## 3. Write each task

Copy `task-template.md` for each task, with `status: todo` and `origin: planned`, and
fill in every section.

- **Goal:** one goal, and the spec goals (`G1`, …) it serves.
- **Context:** the spec sections to read and the files to start from. The implementor
  reads the spec, so point to it rather than copy it.
- **Acceptance criteria:** falsifiable, as `plan-work` step 5 says, each with how it
  is checked. A spec exit criterion that one task meets is copied into that task. One
  that several tasks meet together is split, so that each part is checked in the task
  that makes it true.

## 4. Check the plan

- The graph has no cycle, and every `depends_on` names a task that exists.
- Every exit criterion of the spec is met by the acceptance criteria of some task.
  Write the mapping in the spec's Exit criteria, after each criterion: "Tasks: 02, 05."
- Every task serves at least one goal.

Show the user the list of tasks (id, goal, depends on) and the graph as a Mermaid
flowchart, and iterate if they ask. Then set the spec's status to `In progress` and
tell the user the project is ready for `run-project`.
