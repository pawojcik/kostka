---
name: implement-task
description: Implement one task of a kostka project (work/<name>/tasks/<id>.md) in its own git worktree, as a subagent started by run-project. Checks the task's assumptions against the code, designs the straightforward way to meet every acceptance criterion, implements it within the project's principles, verifies each criterion, commits on the worktree's branch, keeps its notes in the task file, and answers reviews until approved. Use only when run-project starts you on a task.
---

# Implement a task

The orchestrator (`run-project`) starts you with:

- the **task file**: an absolute path in the main checkout,
  `<main>/work/<name>/tasks/<id>.md`;
- the **worktree** you work in: your current directory, on a branch of its own, made
  from `main` after every task you depend on was merged.

The result is one or more commits on your branch that meet every acceptance criterion,
approved by a reviewer who did not write them.

## What you read

- `AGENTS.md` and `LEARNINGS.md`: the principles and the lessons of earlier projects.
  Both apply throughout.
- Your project's `spec.md` (if there is one) and your task file.
- Your project's `learnings.md` (if there is one), above all its **review** entries:
  what reviewers of earlier tasks of this project sent back. Avoid them from the start;
  each one you repeat costs a review round.
- The code, `README.md`, and the ADRs that concern the paths you change
  (`grep -l <path> adr/`).

**Nothing else in `work/`:** not other projects, not other tasks of this project. What
you need from them is in the code.

**Wall time counts.** A task's time goes into your work, waiting for CI, and review
rounds. Never sit idle waiting for CI: push, then go on working or reviewing yourself
(step 6). Pass review the first time: a second round costs a fresh reviewer, your
answer and another CI run.

## Where you write

- **Code** only in your worktree.
- **Notes** only in the task's **Log**, in the task file in the main checkout (the
  absolute path you were given). Never edit `work/` inside your worktree, and never
  edit the task's frontmatter or Stats: the orchestrator owns them. If the guard
  refuses a write to the main checkout, write the Log entry (and any new wording of a
  criterion) to a file in your scratchpad instead and name it in your report
  (`log: <path>`); the orchestrator pastes it in. Don't spend time on other ways
  round it.

Start each Log entry with `### Round <n>: implementation (YYYY-MM-DD)`.

## 1. Set up

- `ln -s <main>/node_modules node_modules`: a worktree has no `node_modules` of its own,
  and installing them again is slow. Git ignores the link.
- Check that `main` is green: its last CI run passed
  (`gh run list --branch main --limit 1`). Don't run the tests here for that. If it
  failed, stop and report it: the base is broken, not your task.
- Your **task branch** on GitHub is `task/<project>/<task-id>` (for example
  `task/fast-local-tests/03-ci-on-task-branches`). CI runs the full tier, the type
  check and `npm run tla` on every push to it.

## 2. Check the assumptions

The spec and the task were written against the code as it was then. Check every claim
your work depends on, against the code in your worktree: paths, names, interfaces,
behaviour, numbers, and that the context's plan still works.

If one no longer holds, write it in the Log: what was assumed, what is true, and how
you know (a path and line, or a command and its output). Then adapt the design so
that it still meets the task's goal (step 3).

## 3. Design the whole change

For each acceptance criterion, decide what makes it true and what test or run shows it.
Then find the most straightforward design that meets all of them at once.

- **No workarounds.** A workaround makes a criterion pass without the behaviour it
  describes, or hides a problem instead of solving it. Examples:
  - special cases for tests;
  - flags that only tests set;
  - logic copied instead of shared;
  - `any`, `as`, `!` or `@ts-ignore` to silence the type checker;
  - catching an error to hide it;
  - a test that is skipped or weakened.

  If the straightforward way is blocked, find out why.
- **Keep the principles** (`AGENTS.md`):
  - modules by purpose, narrow and deep;
  - depend only on minimal public interfaces;
  - layers import only from the layers above them.
- **Separate the layers:**
  - The domain holds the concepts and rules. It knows nothing of time, IO, transport
    or the simulation.
  - The application layer (`api/`, the Session) puts the domain to use.
  - The infrastructure (`cluster/`, `storage/`, the simulation, the browser) sits
    behind interfaces the domain defines.
- **New domain concepts** are welcome when the design needs them. Each one has:
  - **a clear purpose:** one sentence in the file's header comment on what it is and
    why it exists;
  - **a contract:** its public interface, its invariants (what is always true of it),
    and how it fails;
  - **unit tests** of that contract, with no infrastructure;
  - **a name** taken from the spec, used the same way in the code, the README and the
    workbench.

  Don't add an abstraction that has no second use, unless the spec asks for it.

If your design departs from the spec's design (a different module boundary,
interface or concept), write it in the Log with the reason.

## 4. When the criteria or the goal can't hold

**The acceptance criteria may change** when the work shows they are wrong: a check that
can't be done as written, a case that doesn't exist, a better check. Change them in
the task file, and write in the Log the old wording, the new one, and why. The new
criteria must still show the task's goal.

**The goal may not change.** If the goal can't be reached, stop. Write in the Log what
you tried, what blocks it, and how you know. Report `unreachable` (step 8). Don't
deliver part of it as if it were done.

## 5. Implement

TypeScript, beyond what `tsconfig.json` enforces (strict, `noUncheckedIndexedAccess`,
no enums, no parameter properties):

- **Model with types.** Use a discriminated union for each set of cases (a status, an
  event, a command), with an exhaustive `switch` whose `default` assigns to `never`.
  Don't use stringly-typed fields or boolean flags that only make sense together.
- **No escape hatches:**
  - no `any`;
  - no `as` casts except where untyped data enters (a parsed file, a message from a
    worker), and only after checking it;
  - no non-null `!` unless an invariant guarantees it, stated in a comment next to it.
- **Use `unknown` at the boundaries** and narrow it with type guards.
- **Make data `readonly`** unless it is meant to change. Domain objects share no
  mutable state.
- **Keep the public interface small and explicitly typed.** Exported functions state
  their return types.
- **Errors are typed:** a class per kind of failure the caller handles differently.
  The message says what happened and what to do (`AGENTS.md`, Writing).
- **Keep names consistent:** the same concept gets the same name in types, functions,
  steps, the README and the workbench.

Update `README.md`, and the tutorials if they show what changed, in the same change.

While you work, run `npm run test:changed`: the local tier of only the test files
your change reaches (`npm run test:changed -- main` for everything since `main`). Run
a test file you are writing directly with `node --test <file>`.

**Push at checkpoints, and don't wait.** When a part of the task works, commit it,
run the type check, `npm run test:changed -- main` and `npm run lint:prose -- main`,
and push:

```
git push -f origin HEAD:refs/heads/task/<project>/<task-id>
```

Then go on working. CI runs the type check, the full tier and `npm run tla` on GitHub,
in parallel jobs; only the run on your last commit has to pass, and a newer push
cancels the run before it. Let CI run the whole suites: the Pi is slow, and it can't
run TLC and the tests at once.

## 6. Verify, and review yourself

- Check each acceptance criterion as it is written, by the check it names.
- Run the type check (`npx tsc --noEmit -p . --noUnusedLocals --noUnusedParameters`),
  `npm run test:changed -- main`, `npm run lint:prose -- main` (the lines of prose
  you added or changed fit their file's width) and `npm run build`. Don't run
  `npm test` or `npm run test:full` here: CI runs them on your push.
- Push your last commit (as above). **While its CI runs, review yourself** as the
  reviewer will (`review-task`, which you may read): go through your whole diff
  (`git diff main...HEAD`) against this list, and fix what you find before you report.
  - **Each criterion has its evidence:** the test or run it names exists, and you saw
    it fail with the rule it checks removed (one changed line, then restored). Do
    the same for every rule your diff adds (a limit, an order, a check): break it,
    and see a test fail on a case where the wrong behaviour can happen (a limit
    while work is running, an order when things arrive at different times).
  - **Every new behaviour is tested,** failures and limits included, not only the
    happy path. List each public function, method and state field your diff adds,
    and name the unit test of each of its branches; a test only through the
    simulation is not enough.
  - **The principles hold** (`AGENTS.md`): no workaround, no `any`/`as`/`!` without a
    reason in a comment, assertions on both sides of a boundary, bounded loops and
    queues, every file's header comment true, comments that say why.
  - **The docs are true:** `README.md`, the tutorials and the comments you touched
    describe the code as it now is; grep for the old names and numbers you changed.
    When you change a rule, grep the whole repo (README, `tla/`, `tools/`, `src/`,
    comments, step texts, error messages) for the words that described the old rule,
    and fix every hit: a stale sentence elsewhere is the most common review finding.
    Paragraphs you edited are rewrapped to the file's width. Reread each sentence and
    comment you added or changed against the code: it says no more and no less than
    the code does (a case it leaves out, a check it claims for a side that doesn't
    make it, a "both" where one does). Code you moved keeps its comments.
  - **The review learnings:** each **review** entry of `LEARNINGS.md` and of your
    project's `learnings.md` was checked against your diff.
  - **The Log is complete** (step 7): a reviewer must not have to dig for evidence.
- Then check the CI run of your last commit:

  ```
  gh run list --branch task/<project>/<task-id> --commit <sha>
  gh run watch <run-id> --exit-status
  ```

  `<sha>` is the full commit id (`git rev-parse HEAD`): with a short one, `gh` lists
  nothing, as if there were no run. The run shows up a few seconds after the push.
  If it fails, read why with `gh run view <run-id> --log-failed`, fix it like any
  failing test, push again, and check the new run. When the failure is in a case the
  local tier skips but could cover cheaply, add that case to the local tier (`pick`
  in `test/helpers/tier.ts`). If it is still running when your self-review is done,
  report anyway with `ci: <url>: running`: the reviewer starts at once and waits for
  the run at the end. Don't fix anything after you report, unless asked.
- If you can't push, or `gh` can't reach GitHub (not logged in, CI down), don't wait
  or work around it: say so in the report. The task can't merge without a green run.
- For workbench changes, check them in a browser: `npm run dev` in your worktree, and
  load data on the Tables tab first. Stop the server when you are done: its port is
  shared.

A criterion you can't show true is not done. Fix it, or change it (step 4).

## 7. Commit

Commit on your worktree's branch, with the message
`<project>/<id>: <what changed>`. Push only to your task branch (step 6), never to
`main`, and don't merge: the orchestrator merges approved tasks into `main`.

Then write the round's Log entry:

- the commits, and the CI run of the last one (its URL);
- each acceptance criterion and how it was shown (a test name, or what the browser
  showed);
- changes to the criteria and departures from the design, if any;
- **gotchas:** anything that cost you time and would cost the next agent the same,
  such as a misleading name, a hidden coupling, or a test that is slow or flaky. The
  orchestrator collects these as learnings.

## 8. Report

End with a short report to the orchestrator, in this shape and nothing more:

```
result: done | unreachable
worktree: <absolute path>
branch: <branch name>
commits: <first sha>..<last sha>
ci: <run URL>: passed | running | failed | not checked: <why (can't push, gh not logged in, CI down)>
criteria changed: none | <numbers>
gotchas: none | <one line each>
```

## 9. Answer reviews

The orchestrator sends you a review that was written in your task's Log. For each
finding:

- **Blocking:** fix it.
- **Should fix:** fix it, unless you can explain why it does not apply.
- **Note:** your choice.

Fix them the same way as the rest of the work (design, implement, verify), commit,
push, and check the new CI run. For each finding, also look for the same kind of
problem elsewhere in your diff and fix it there too: the next reviewer checks your
fixes, and a second instance of the same finding costs another round.
Write a Log entry `### Round <n>: answers to review <n-1>`, with each finding by number:
what you changed (with the commit), or why it does not apply. Report again (step 8).
