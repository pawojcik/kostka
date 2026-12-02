# Learnings

Lessons from earlier projects in `work/`, for every agent that plans, implements or
reviews: what kept coming up in reviews, what cost implementors time, what plans
missed. `fold-learnings` keeps the 20 that were seen most often and most recently. A
group of them that one general rule covers becomes a principle in `AGENTS.md`.

### Node and npx are not on PATH on this machine

- **Kind:** gotcha
- **Score:** 7.98 (2026-11-29)
- **Seen:** 2026-11-28 ×2, 2026-11-29 ×6
- **Projects:** nodes-as-machines
- **Do:** run the type check, tests and build with `PATH=/home/pwojcik/.local/node/bin:$PATH`.

### A worktree agent can't write files in the main checkout

- **Kind:** planning
- **Score:** 6.99 (2026-11-29)
- **Seen:** 2026-11-28, 2026-11-29 ×6
- **Projects:** nodes-as-machines
- **Do:** an implementor in a worktree writes its Log entry to a file in the scratchpad and names it in its report; the orchestrator pastes it into the task file. (`implement-task` and `run-project` should say so.)

### Run the local tier here; the full tier runs on CI

- **Kind:** gotcha
- **Score:** 5.99 (2026-11-29)
- **Seen:** 2026-11-28, 2026-11-29 ×5
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** run `npm run test:changed` while you work and `npm test` (the local tier, under a minute) before you push; leave `npm run test:full` (about 6 minutes on this machine) to CI on your task branch, and check its run on your last commit with `gh run watch <run-id> --exit-status`. Run any long command in the foreground with a 600000 ms timeout; if the harness moves it to the background, wait with a blocking `until grep …` loop on its output, never for a notice (an agent once waited 8.5 hours for one that never came).

### A worktree starts from the pushed main, not the local one

- **Kind:** planning
- **Score:** 4.99 (2026-11-29)
- **Seen:** 2026-11-28, 2026-11-29 ×4
- **Projects:** nodes-as-machines
- **Do:** an implementor checks `git log` first and fast-forwards its empty branch to local `main`; or the orchestrator pushes `main` before starting a task. (`run-project` should say so.)

### A criterion stated a number the code never produced

- **Kind:** planning
- **Score:** 2.00 (2026-11-29)
- **Seen:** 2026-11-29 ×2
- **Projects:** nodes-as-machines
- **Do:** when a criterion names a number the code derives (partitions, slots), check how the code derives it before writing the task.

### No browser tool for agents; headless Chromium over CDP works

- **Kind:** gotcha
- **Score:** 2.00 (2026-11-29)
- **Seen:** 2026-11-29 ×2
- **Projects:** nodes-as-machines
- **Do:** check the workbench with headless `chromium --remote-debugging-port` and a small CDP script over Node's WebSocket; restart `npm run dev` after a change to the CSS alone (it copies `style.css` only when the bundle rebuilds).

### An interrupted task leaves partial work that may be wrong

- **Kind:** planning
- **Score:** 1.99 (2026-11-29)
- **Seen:** 2026-11-28, 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when resuming, read the task files' status and Log to see where it stopped; treat a worktree's uncommitted changes as a draft: read the diff, and run the whole suite before building on it.

### The golden fixture breaks on any change to simulated time, and has no recorder

- **Kind:** gotcha
- **Score:** 1.98 (2026-11-29)
- **Seen:** 2026-11-28 ×2
- **Projects:** nodes-as-machines
- **Do:** when a change moves simulated time on purpose, expect `test/api/golden.test.ts` to fail, check that only the times changed (the step counts are the same), and record the fixture again. A plan that changes time should say so in the task.

### A grep for a renamed setting misses its shorthand uses

- **Kind:** gotcha
- **Score:** 1.00 (2026-11-29)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when renaming a setting, grep for the bare name too (`{ workers }`), and let the type check (an unknown key refused) find the rest.

### A new domain class tested only through the engines

- **Kind:** review
- **Score:** 1.00 (2026-11-29)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** every new module in `src/` gets its own test file in `test/` that checks its contract directly: each method, each error and its message.

### The worktree guard refuses some shell commands

- **Kind:** gotcha
- **Score:** 1.00 (2026-11-29)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** run git commands on their own; stop a server by its pid, not `pkill -f`.

### Comments still name a file or a job that moved

- **Kind:** review
- **Score:** 1.00 (2026-11-29)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** after renaming a file or moving a responsibility, grep `src/` and `README.md` for the old file name and for the job's words, and fix every comment that still says the old thing.

### A failure's effect on the state was planned in no task

- **Kind:** planning
- **Score:** 1.00 (2026-11-29)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when a spec states what a failure does, give each task that builds a part of the state (accounts, metrics, frames) a criterion for that state after the failure.

### Two views copy the same computation

- **Kind:** review
- **Score:** 1.00 (2026-11-29)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when a second view needs a computation another view has, move it into one function with no DOM and test it in `test/ui/`.

### `node --test` on a directory fails; a stopped dev server can keep its port

- **Kind:** gotcha
- **Score:** 1.00 (2026-11-29)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** pass test files, not a directory, to `node --test`; after stopping `npm run dev`, check `ss -ltnp` for port 8765 and kill what holds it.

### A task's design leaked into the next task's scope

- **Kind:** planning
- **Score:** 0.99 (2026-11-29)
- **Seen:** 2026-11-28
- **Projects:** nodes-as-machines
- **Do:** when planning tasks, check that each task's own design works on its own; a rule that the first change already breaks belongs in that change.

### Scripted text replacements break lines

- **Kind:** gotcha
- **Score:** 0.99 (2026-11-29)
- **Seen:** 2026-11-28
- **Projects:** nodes-as-machines
- **Do:** after any scripted edit, read `git diff` for split lines and stray blank lines; rewrap a paragraph whole, not one line.

### A sampled size estimate doesn't add up across calls

- **Kind:** gotcha
- **Score:** 0.99 (2026-11-29)
- **Seen:** 2026-11-28
- **Projects:** nodes-as-machines
- **Do:** don't assert that byte counts from separate `rowsBytes` calls sum to a total; assert on cases where the estimate is exact.
