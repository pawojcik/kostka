# Learnings

Lessons from this project, for its later tasks and for fold-learnings at the end.

### A worktree agent can't write the task's Log in the main checkout

- **Kind:** planning
- **Seen:** 2026-12-03 (01)
- **Evidence:** 01 round 1: the guard refused the Edit; the Log came as a scratchpad file.
- **Do:** write the Log entry to a scratchpad file and name it in the report (`log:`); the orchestrator pastes it in (now in `implement-task`).

### A workflow file with `: ` in an unquoted `run:` value fails with no jobs and no reason

- **Kind:** gotcha
- **Seen:** 2026-12-03 (01)
- **Evidence:** 01 round 1 gotchas.
- **Do:** quote `run:` values that hold `: `, and check the file with `python3 -c 'import yaml,sys; yaml.safe_load(open(sys.argv[1]))' <file>` before pushing.

### TLC's progress goes to `.cache/tla/<name>.out`, not the CI log

- **Kind:** gotcha
- **Seen:** 2026-12-03 (01)
- **Evidence:** 01 round 1 gotchas.
- **Do:** read states per minute from `.cache/tla/<name>.out` (CI prints it only when a check fails or is stopped).

### The Pi's test runs are limited by memory, not cores

- **Kind:** gotcha
- **Seen:** 2026-12-04 (10)
- **Evidence:** 10 round 1: 4 groups of test processes swap (55-87 s); 2 groups take 42-46 s; times vary by 20 s with memory state.
- **Do:** run at most 2 test processes at once on the Pi, and measure 3 runs in a row before stating a time.

### A TLC counterexample may not be reachable in the simulation as it stands

- **Kind:** planning
- **Seen:** 2026-12-04 (02)
- **Evidence:** 02 round 1 changed criterion 1: the model's `Dispatch` is a step of its own, but `Coordinator.workerGone` dispatches at once, so the 3-file case needed 4 files and a slow first one.
- **Do:** when a criterion asks to reproduce a model's counterexample in the simulation, plan for the model's steps being finer than the code's; find a reachable case first (a scratch search over stops and sizes) and state that one.

### Scenario tests need the cost model and conditions, not step counts

- **Kind:** gotcha
- **Seen:** 2026-12-04 (02)
- **Evidence:** 02 round 1 gotchas: measured CPU made a run stuck only sometimes; one `step()` can record several events.
- **Do:** use `cpu: "model"` in scenario tests and searches; stop a node when a condition on `events` holds, not after n `step()` calls; make one split slow with `io: "slow"` and a large file of strings that don't compress.

### Text that describes a changed rule is left stale

- **Kind:** review
- **Seen:** 2026-12-04 (01, 02)
- **Evidence:** 01 round 1 (a header comment on how CI runs the tests), 02 round 1 (the old Limit rule in README, a TLA comment, an MC header and a trace check's text).
- **Do:** after changing a rule, grep the whole repo (README, `tla/`, `tools/`, `src/`, comments and messages) for the words that described the old rule, not only for the names you changed, and fix every hit.
