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
