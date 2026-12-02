# Learnings

Lessons from earlier projects in `work/`, for every agent that plans, implements or
reviews: what kept coming up in reviews, what cost implementors time, what plans
missed. `fold-learnings` keeps the 20 that were seen most often and most recently. A
group of them that one general rule covers becomes a principle in `AGENTS.md`.

### A worktree agent can't write files in the main checkout

- **Kind:** planning
- **Score:** 9.76 (2026-12-03)
- **Seen:** 2026-11-28, 2026-11-29 ×6, 2026-12-02 ×3
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** an implementor in a worktree writes its Log entry to a file in the scratchpad and names it in its report; the orchestrator pastes it into the task file. (`implement-task` and `run-project` should say so.)

### Node and npx are not on PATH on this machine

- **Kind:** gotcha
- **Score:** 7.74 (2026-12-03)
- **Seen:** 2026-11-28 ×2, 2026-11-29 ×6
- **Projects:** nodes-as-machines
- **Do:** run the type check, tests and build with `PATH=/home/pwojcik/.local/node/bin:$PATH`.

### Run the local tier here; the full tier runs on CI

- **Kind:** gotcha
- **Score:** 5.81 (2026-12-03)
- **Seen:** 2026-11-28, 2026-11-29 ×5
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** run `npm run test:changed` while you work and `npm test` (the local tier, under a minute) before you push; leave `npm run test:full` (about 6 minutes on this machine) to CI on your task branch, and check its run on your last commit with `gh run watch <run-id> --exit-status`. Run any long command in the foreground with a 600000 ms timeout; if the harness moves it to the background, wait with a blocking `until grep …` loop on its output, never for a notice (an agent once waited 8.5 hours for one that never came).

### A worktree starts from the pushed main, not the local one

- **Kind:** planning
- **Score:** 4.84 (2026-12-03)
- **Seen:** 2026-11-28, 2026-11-29 ×4
- **Projects:** nodes-as-machines
- **Do:** an implementor checks `git log` first and fast-forwards its empty branch to local `main`; or the orchestrator pushes `main` before starting a task. (`run-project` should say so.)

### The worktree guard refuses some shell commands

- **Kind:** gotcha
- **Score:** 2.96 (2026-12-03)
- **Seen:** 2026-11-29, 2026-12-02, 2026-12-03
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** run each git command in its own call, without `git -C` and without `&&` chains; edit files with the Edit tool, not a long heredoc; stop a process by its pid, never `pkill -f` (it kills the agent's own shell).

### `node --test` refuses a directory and ignores options after the files; a stopped dev server can keep its port

- **Kind:** gotcha
- **Score:** 1.96 (2026-12-03)
- **Seen:** 2026-11-29, 2026-12-02
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** pass test files, not a directory, to `node --test`, and put its options before the files (`node --test <files> --test-reporter=tap` ignores the reporter); after stopping `npm run dev`, check `ss -ltnp` for port 8765 and kill what holds it.

### Edited paragraphs are left wrapped badly

- **Kind:** gotcha
- **Score:** 1.95 (2026-12-03)
- **Seen:** 2026-11-28, 2026-12-02
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** after any edit to a paragraph (by hand or by a script), rewrap the whole paragraph to the file's width and read `git diff` for split lines, overlong lines and stray blank lines.

### No browser tool for agents; headless Chromium over CDP works

- **Kind:** gotcha
- **Score:** 1.94 (2026-12-03)
- **Seen:** 2026-11-29 ×2
- **Projects:** nodes-as-machines
- **Do:** check the workbench with headless `chromium --remote-debugging-port` and a small CDP script over Node's WebSocket; restart `npm run dev` after a change to the CSS alone (it copies `style.css` only when the bundle rebuilds).

### An interrupted task leaves partial work that may be wrong

- **Kind:** planning
- **Score:** 1.93 (2026-12-03)
- **Seen:** 2026-11-28, 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when resuming, read the task files' status and Log to see where it stopped; treat a worktree's uncommitted changes as a draft: read the diff, and run the whole suite before building on it.

### The golden fixture breaks on any change to simulated time, and has no recorder

- **Kind:** gotcha
- **Score:** 1.92 (2026-12-03)
- **Seen:** 2026-11-28 ×2
- **Projects:** nodes-as-machines
- **Do:** when a change moves simulated time on purpose, expect `test/api/golden.test.ts` to fail, check that only the times changed (the step counts are the same), and record the fixture again. A plan that changes time should say so in the task.

### `gh run list --commit` needs the full commit id

- **Kind:** gotcha
- **Score:** 1.00 (2026-12-03)
- **Seen:** 2026-12-03
- **Projects:** fast-local-tests
- **Do:** pass `$(git rev-parse HEAD)` to `gh run list --commit`, and retry for a few seconds after a push: the run appears late.

### On this machine, test time goes to starting processes

- **Kind:** gotcha
- **Score:** 0.99 (2026-12-03)
- **Seen:** 2026-12-02
- **Projects:** fast-local-tests
- **Do:** each Node process costs about 1 s of CPU to start here; before cutting test cases, measure that cost, and run many small test files in a few processes (`--test-isolation=none`, `--test-shard`) with Node's compile cache, as `tools/test.mjs` does.

### Reviewers approve with "should fix" findings that break a goal

- **Kind:** review
- **Score:** 0.99 (2026-12-03)
- **Seen:** 2026-12-02
- **Projects:** fast-local-tests
- **Do:** a reviewer marks as blocking any finding that breaks a goal's promise (a time target, a check that never runs); "should fix" is only for what can wait.

### A test that reads source as text is invisible to an import graph

- **Kind:** gotcha
- **Score:** 0.99 (2026-12-03)
- **Seen:** 2026-12-02
- **Projects:** fast-local-tests
- **Do:** when tests are selected by their imports (`npm run test:changed`), a test that reads files instead of importing them needs an explicit rule (`READS_AS_TEXT` in `tools/affected-tests.ts`); add one for each such test.

### Agents can act outward only where a permission rule allows it

- **Kind:** planning
- **Score:** 0.99 (2026-12-03)
- **Seen:** 2026-12-02
- **Projects:** fast-local-tests
- **Do:** when a plan has agents push, call a service or write outside the worktree, check that the permission rules (`.claude/settings.json`) allow exactly that, and put the rule in the plan; an agent never asks the orchestrator to do what it was refused.

### A grep for a renamed setting misses its shorthand uses

- **Kind:** gotcha
- **Score:** 0.97 (2026-12-03)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when renaming a setting, grep for the bare name too (`{ workers }`), and let the type check (an unknown key refused) find the rest.

### A new domain class tested only through the engines

- **Kind:** review
- **Score:** 0.97 (2026-12-03)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** every new module in `src/` gets its own test file in `test/` that checks its contract directly: each method, each error and its message.

### Comments still name a file or a job that moved

- **Kind:** review
- **Score:** 0.97 (2026-12-03)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** after renaming a file or moving a responsibility, grep `src/` and `README.md` for the old file name and for the job's words, and fix every comment that still says the old thing.

### A failure's effect on the state was planned in no task

- **Kind:** planning
- **Score:** 0.97 (2026-12-03)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when a spec states what a failure does, give each task that builds a part of the state (accounts, metrics, frames) a criterion for that state after the failure.

### Two views copy the same computation

- **Kind:** review
- **Score:** 0.97 (2026-12-03)
- **Seen:** 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when a second view needs a computation another view has, move it into one function with no DOM and test it in `test/ui/`.
