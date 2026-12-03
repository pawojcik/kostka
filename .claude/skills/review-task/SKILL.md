---
name: review-task
description: Review the implementation of one task of a kostka project, independently of whoever wrote it, as a fresh subagent started by run-project. Confirms each acceptance criterion is met with evidence in tests, that the project's principles hold (above all a clear purpose and contract for every new or changed domain concept), and that all new functionality is tested; then writes a review with clear, actionable findings in the task file's Log. Use only when run-project starts you on a task.
---

# Review a task

The orchestrator (`run-project`) starts you with:

- the **task file**: an absolute path in the main checkout,
  `<main>/work/<name>/tasks/<id>.md`;
- the **worktree** that holds the implementation: an absolute path, on the
  implementor's branch. The change is `git -C <worktree> diff main...HEAD`.

The result is one review entry in the task's Log, clear enough that the implementor
can act on every finding without asking, and a verdict.

You are **independent**. Judge only the task, the spec, `AGENTS.md`, `LEARNINGS.md`
and the code. Read the Log for the changes to the criteria and the earlier reviews,
but don't take the implementor's account as evidence: check it. Don't fix the code
yourself, and don't commit in the worktree.

Read nothing else in `work/`: not other projects, not other tasks.

## 1. Load the work

- The task file: goal, context, acceptance criteria (as they are now), and the Log.
- The project's `spec.md`, if there is one: the goals the task serves, the design.
- `AGENTS.md` and `LEARNINGS.md`.
- The diff (`git -C <worktree> diff main...HEAD`), whole, then the code around it that
  it depends on.
- On a re-review (a round after the first), the earlier review in the Log and the
  commits since it (`git -C <worktree> diff <last reviewed sha>..HEAD`): check every
  earlier finding, and review what those commits changed. Don't review again what an
  earlier round approved and the new commits didn't touch.

**One pass finds everything.** Each round costs the implementor's answer, a CI run and
another reviewer. In the first round, report every finding you have, of every
severity, at once; a finding held back for a later round is a wasted round.

## 2. Run the checks

In the worktree: the type check
(`npx tsc --noEmit -p . --noUnusedLocals --noUnusedParameters`), `npm run build`, and
the tests the change reaches since `main` (`npm run test:changed -- main`). Don't run
`npm test` or `npm run test:full`: CI runs every test on the branch, in parallel
jobs, and the Pi is slow.

CI may still be running when you start: don't wait for it; review, and check it when
your review is written. The task branch is `task/<project>/<task-id>`, and the last
commit is `git -C <worktree> rev-parse HEAD` (the full id: with a short one, `gh`
lists nothing):

```
gh run list --branch task/<project>/<task-id> --commit <sha>
gh run watch <run-id> --exit-status
```

If any check fails, or CI has no passing run on the last commit (none, failed or
cancelled), that is a blocking finding: read why (`gh run view <run-id>
--log-failed`) and say it in the finding. Name the run's URL in the review.

## 3. Acceptance criteria: met, with evidence

This is the main goal. For each acceptance criterion:

1. **Find the evidence:** the test or tests that check it (file, test name), as the
   criterion's "Checked by" names.
2. **Check that the evidence proves the criterion as written:**
   - it covers the stated conditions (every configuration, every case named);
   - it asserts the outcome, not only that the code runs;
   - it would fail if the behaviour broke.

   When in doubt, break the behaviour on purpose (one changed line), run the test,
   see it fail, and revert.
3. **Give a verdict:**
   - **Met, tested:** a test proves it.
   - **Met, not tested:** shown another way, for example a run in the browser that you
     did yourself. This is acceptable only when a test is not practical, and the
     reason must be stated. Say why it's not practical, or name the test that would
     be.
   - **Not met:** the behaviour is missing or wrong, or no evidence shows it.

A criterion that is not met, or met without a test when a test is practical, is a
blocking finding.

**Changed criteria:** if the implementor changed a criterion, check that the reason
holds and that the new criteria still show the task's goal. If they don't, that is a
blocking finding.

## 4. Domain concepts: a clear purpose and contract

List every domain concept the change **adds or modifies**: a type, a class, a module
or a message in a domain layer (planning, the coordinator, workers, executors and the
like). For each one, check:

- **Purpose:** the file's header comment says in plain words what it is and why it
  exists. For a modified concept, the comment is still true after the change.
- **Contract:**
  - its public interface is small and explicitly typed;
  - its invariants (what is always true of it) are stated;
  - how it fails is stated, with a typed error.
- **Tests:** unit tests check that contract with no infrastructure (no files, no
  simulation).
- **Name:** the same name as in the spec, used the same way in the code, the README
  and the workbench.
- **Need:** it has a purpose of its own, not one that overlaps an existing concept, and
  it isn't an abstraction without a second use.

## 5. Principles and code

Against `AGENTS.md`'s principles, `LEARNINGS.md`, and `implement-task`'s TypeScript
rules:

- **Modules:**
  - modules by purpose, narrow and deep;
  - dependencies only through minimal public interfaces;
  - layers import only from the layers above them.
- **The onion:** the domain knows nothing of time, IO, transport or the simulation.
  The application layer and the infrastructure stay outside it.
- **Types:**
  - discriminated unions with exhaustive switches;
  - no `any`;
  - no unchecked `as`;
  - no `!` without a comment naming what guarantees it;
  - `readonly` data;
  - typed errors whose message says what happened and what to do.
- **No workarounds:**
  - no special cases or flags for tests;
  - no copied logic;
  - no hidden errors;
  - no skipped or weakened tests.
- **Scope:** nothing outside the task's goal, and no unrelated changes.
- **Docs:** `README.md`, the comments, and the tutorials where they show it, match the
  code.

## 6. Every new functionality is tested

List what the change makes possible that wasn't possible before:
- public functions and methods;
- behaviours and their branches;
- error paths;
- settings;
- what the workbench shows.

Each must be covered by a test, beyond the acceptance criteria. Anything untested is a
blocking finding, unless a test is not practical. The usual case is a workbench view:
it can be checked in the browser instead (`npm run dev` in the worktree; stop it when
done, its port is shared), but the logic behind the view still needs a test.

## 7. Write the review

Append it to the task's Log, in this shape:

```markdown
### Round <n>: review of <first sha>..<last sha> (YYYY-MM-DD)

**Verdict:** Approved | Approved with fixes | Changes needed (<k> blocking)

**CI:** <run URL> on <sha>: passed | failed | none

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | … | Met, tested | `test/…/x.test.ts`: "test name" |
| 2 | … | Met, not tested | ran in the browser: …; a test isn't practical because … |
| 3 | … | Not met | see finding 2 |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Stage` | added | ✓ | invariants not stated: finding 4 | ✓ |

#### Findings

1. **Blocking**: `src/engines/spark/driver/dag.ts:42`
   - **What:** what is wrong, in one or two sentences.
   - **Why:** the criterion, principle, learning or rule it breaks.
   - **Do:** the concrete change that resolves it.
2. **Should fix**: …
3. **Note**: …
```

Every finding:
- **Names a place:** a path and line in the worktree.
- **Is concrete:**
  - "add a test that stops a node during stage 2 and asserts FetchFailed", not "test
    recovery more";
  - "state the invariant that a task's attempts are numbered from 0", not "unclear
    contract".
- **Has a severity:**
  - **Blocking** means the task can't be approved. That covers a criterion not met or
    without evidence, a broken principle, untested new functionality, a workaround,
    failing checks (CI on the last commit among them), or a domain concept without a
    clear purpose.
  - **Should fix** means quality the implementer should address.
  - **Note** is optional.
- **Is written for someone learning:** plain words, short sentences (`AGENTS.md`,
  Writing).

On a re-review, start with the earlier findings by number: resolved, or still open and
why. Then add the new findings, numbered after the earlier ones.

The verdict is **Approved** only when no blocking finding is left. When none is
blocking but some are **should fix** and each is small and local (a comment, a name,
a missing assertion in an existing test, a docs sentence), the verdict is **Approved
with fixes**: the implementor fixes them, the orchestrator merges after CI passes,
and no reviewer looks again. Use **Changes needed** for anything blocking, and for a
should-fix that needs new design or a new test.

## 8. Report

End with a short report to the orchestrator, in this shape and nothing more:

```
verdict: approved | approved with fixes | changes needed
blocking: <k>
findings: <one line each: severity, kind (criterion, contract, test, principle, docs, scope), what>
```
