# Learnings: nodes-as-machines

### Node and npx are not on PATH on this machine

- **Kind:** gotcha
- **Seen:** 2026-11-28 (01)
- **Evidence:** implementor report of 01, round 1.
- **Do:** run the type check, tests and build with `PATH=/home/pwojcik/.local/node/bin:$PATH`.

### The full test suite takes about 5 minutes

- **Kind:** gotcha
- **Seen:** 2026-11-28 (01)
- **Evidence:** implementor report of 01, round 1.
- **Do:** run `npm test` in the background, and run the test files you changed directly while you work.

### The golden fixture breaks on any change to simulated time, and has no recorder

- **Kind:** gotcha
- **Seen:** 2026-11-28 (01)
- **Evidence:** 01 round 1: all 162 golden tests failed on their digests of every step's simulated ms; the implementor recorded `test/fixtures/golden-kostka.json` again with a throwaway script.
- **Do:** when a change moves simulated time on purpose, expect `test/api/golden.test.ts` to fail, check that only the times changed (the step counts are the same), and record the fixture again. A plan that changes time should say so in the task.

### A worktree agent can't write files in the main checkout

- **Kind:** planning
- **Seen:** 2026-11-28 (01)
- **Evidence:** 01 round 1: the sandbox refused the implementor's edit of its task file in the main checkout; its Log entry came back in the report, and the orchestrator pasted it.
- **Do:** an implementor in a worktree returns its Log entry in its report, and the orchestrator writes it to the task file. (`implement-task` and `run-project` should say so.)

### A worktree starts from the pushed main, not the local one

- **Kind:** planning
- **Seen:** 2026-11-28 (01)
- **Evidence:** 01's worktree was based on `1b72c9f` (origin/main), while local `main` had the plan commit `5f1411b` on top, so the branch can't be merged with `--ff-only`.
- **Do:** before merging, rebase the task's branch onto local `main`; or push `main` before starting a task. (`run-project` should say so.)

### A task's design leaked into the next task's scope

- **Kind:** planning
- **Seen:** 2026-11-28 (01)
- **Evidence:** 01's implementor moved the rule for forgetting old bookings (the loop's time as the floor), planned for task 02, into 01: threads made the old floor (the earliest core's clock) meaningless.
- **Do:** when planning tasks, check that each task's own design works on its own; a rule that the first change already breaks belongs in that change.

### Scripted text replacements break lines

- **Kind:** gotcha
- **Seen:** 2026-11-28 (01)
- **Evidence:** 01 review round 1, findings 2 and 3: a replace script left a trailing newline after its last replacement, splitting statements and README sentences across lines.
- **Do:** after any scripted edit, read `git diff` for split lines and stray blank lines; rewrap a README paragraph whole, not one line.

### A safety rule with no test that breaks when it is removed

- **Kind:** review
- **Seen:** 2026-11-28 (01)
- **Evidence:** 01 review round 1, finding 1: forgetting old bookings (`Node.forget`, called by the loop) had no test; removing the call left every test green.
- **Do:** for each rule the code enforces (an invariant, a call that must happen), write the test that fails when the rule is removed, and try removing it.
