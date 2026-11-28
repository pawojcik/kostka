---
name: plan-work
description: Plan a change to kostka with the user before any code is written: a feature, a change, a refactoring, a bugfix. Discusses the proposal until the plan is clear, then writes either a project spec (work/<name>/spec.md, with goals, non-goals, design with diagrams and exit criteria) or, for a small change, a single task (work/<name>/tasks/01-<name>.md). Use when the user proposes, plans, designs or specs a change.
---

# Plan work

The input is the user's proposal. The result is a clear, agreed plan in `work/<name>/`:

- a **project**, with `spec.md`, when the change has several parts, a new concept, a
  new boundary or protocol, or changes how the engine works. `plan-tasks` then splits
  it into tasks;
- a **single task**, with only `tasks/01-<name>.md`, when the change is one goal that
  one agent can deliver and one reviewer can judge (an improvement, a refactoring, a
  bugfix).

Write no code here. Both kinds run with `run-project` afterwards.

Everything you write must be self-contained: an agent that knows the codebase but not
this conversation can implement from it alone. Write as `AGENTS.md`'s Writing section
asks.

## 1. Understand the proposal

- Read `AGENTS.md`, `LEARNINGS.md`, the parts of `README.md` and the code the change
  touches, and the ADRs that concern those paths (`grep -l <path> adr/`).
- You may read earlier projects in `work/` for precedent: how a similar change was
  split, what went wrong (their `learnings.md`), what it cost (their `stats.md`).
  Planning is the only time any agent reads another project.
- Ask the user what you can't settle from the code. Don't guess at intent.

## 2. Discuss until the plan is clear

Talk it through with the user: what the change is for, what it leaves out, the design
and its alternatives, what could go wrong. Propose; don't only ask. Point out where the
proposal holds several independent goals, and where a goal can't be checked.

The plan is clear when you can write every section of the spec (or the task) without
an open question. Then agree with the user whether it is a project or a single task.

## 3. Name it

A short, unique kebab-case name (`ls work/`), for example `spark-broadcast-join`. The
folder is `work/<name>/`.

## 4a. A project: write the spec

Copy `spec-template.md` to `work/<name>/spec.md` and fill in every section. Write
"None" rather than drop one.

- **Goals:** numbered `G1`, `G2`, … Each says what will be true afterwards, observable
  from outside the module. Goals are what the project promises; they are kept even
  when the tasks change during execution.
- **Non-goals:** what the project deliberately leaves out, and what stays as it is.
- **Design:** the concepts, the flow and the interfaces that change, in detail, with
  Mermaid diagrams (a sequence diagram for messages, a flowchart for decisions, a
  diagram of modules for boundaries). Follow `AGENTS.md`'s Principles; say where the
  change sits in the onion and what each new public interface is.
- **Exit criteria:** see step 5. Each names the goal it shows.
- **Alternatives:** each with why not.
- **Unreachable goals** and **Changes during execution** start as "None": the
  orchestrator fills them in.

Status is `Draft`. Show the user the spec and iterate until they approve it. Then set
it to `Ready` and tell the user to run `plan-tasks` on it (or run it yourself if they
ask).

## 4b. A single task: write the task

Copy `../plan-tasks/task-template.md` to `work/<name>/tasks/01-<name>.md`, with
`origin: planned` and no dependencies. Its Goal, Context and Acceptance criteria carry
everything a spec would: for a bugfix, how to reproduce the bug and what correct
behaviour is. Show it to the user and iterate until they approve it.

## 5. Criteria

Each criterion (an exit criterion of a spec, an acceptance criterion of a task) is one
sentence that a test or a run can show true or false, about one behaviour, under
stated conditions. It names how it is checked.

- Good: "The coordinator recovers and finishes a query after a worker is gone, while
  other workers with enough memory are up: the same rows as without the failure.
  Checked by: a recovery test in `test/engines/kostka/`."
- Bad: "The coordinator can recover from any failure." (Not falsifiable: any failure?
  Recovered how?)

Cover the goal, what must not change (results, the default behaviour), failures and
limits (memory, a worker gone), and what the workbench shows, if anything.

Commit the plan only when the user asks.
