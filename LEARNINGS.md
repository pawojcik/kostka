# Learnings

Lessons from earlier projects in `work/`, for every agent that plans, implements or
reviews: what kept coming up in reviews, what cost implementors time, what plans
missed. `fold-learnings` keeps the 20 that were seen most often and most recently. A
group of them that one general rule covers becomes a principle in `AGENTS.md`.

### A worktree agent can't write files in the main checkout

- **Kind:** planning
- **Score:** 14.76 (2026-12-03)
- **Seen:** 2026-11-28, 2026-11-29 ×6, 2026-12-02 ×3, 2026-12-03 ×5
- **Projects:** nodes-as-machines, fast-local-tests, coordinator-tla-model
- **Do:** an implementor or reviewer in a worktree writes its Log entry (and any new wording of a criterion) to a file in the scratchpad and names it in its report; the orchestrator pastes it into the task file. (`implement-task`, `review-task` and `run-project` should say so.)

### Node, npx and Java are not on PATH on this machine

- **Kind:** gotcha
- **Score:** 8.73 (2026-12-03)
- **Seen:** 2026-11-28 ×2, 2026-11-29 ×6, 2026-12-01
- **Projects:** nodes-as-machines, coordinator-tla-model
- **Do:** run the type check, tests and build with `PATH=/home/pwojcik/.local/node/bin:$PATH`, and `npm run tla` with `/home/pwojcik/.local/java/bin` added too (a Temurin 21 JRE). An agent can't install them there: the permission check refuses it, so the user does.

### The worktree guard refuses some shell commands

- **Kind:** gotcha
- **Score:** 5.95 (2026-12-03)
- **Seen:** 2026-11-29, 2026-12-01, 2026-12-02, 2026-12-03 ×3
- **Projects:** nodes-as-machines, fast-local-tests, coordinator-tla-model
- **Do:** run each git command in its own call, without `git -C`, `git add -A` or `&&` chains; edit files with the Edit tool, not a heredoc script or a sed with backslash patterns; stop a process by its pid (`pgrep -x java`), never `pkill -f` (it kills the agent's own shell, and a `pgrep -f` wait loop matches itself).

### Run the local tier here; the full tier runs on CI

- **Kind:** gotcha
- **Score:** 5.81 (2026-12-03)
- **Seen:** 2026-11-28, 2026-11-29 ×5
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** run `npm run test:changed` while you work and `npm test` (the local tier, under a minute) before you push; leave `npm run test:full` (about 6 minutes on this machine) to CI on your task branch, and check its run on your last commit with `gh run watch <run-id> --exit-status`. Run any long command in the foreground with a 600000 ms timeout; if the harness moves it to the background, wait with a blocking `until grep …` loop on its output, never for a notice (an agent once waited 8.5 hours for one that never came).

### TLA+ and TLC don't behave as you'd guess

- **Kind:** gotcha
- **Score:** 4.98 (2026-12-03)
- **Seen:** 2026-12-01, 2026-12-03 ×4
- **Projects:** coordinator-tla-model
- **Do:** in an action, write `IF c THEN TRUE ELSE e` instead of `c \/ e` when `e` is undefined unless `c` is false (TLC evaluates both branches); never write `(*` in a comment (it opens a nested one); bind a large constant once (`X == Y`), since TLC re-evaluates a definition that replaces a constant on every read; don't wrap recursive arguments in `TLCEval`; a .cfg can replace one definition (`Step <- MutStep`), so a variant of the model needs no copy; a step that is always enabled (a stop below its limit) hides a deadlock, so only a liveness property shows a stuck run there; `kill -3` the java process shows where TLC stalls.

### A worktree starts from the pushed main, not the local one

- **Kind:** planning
- **Score:** 4.84 (2026-12-03)
- **Seen:** 2026-11-28, 2026-11-29 ×4
- **Projects:** nodes-as-machines
- **Do:** an implementor checks `git log` first and fast-forwards its empty branch to local `main`; or the orchestrator pushes `main` before starting a task. (`run-project` should say so.)

### TLC on this machine: measure states, and run one at a time

- **Kind:** gotcha
- **Score:** 2.98 (2026-12-03)
- **Seen:** 2026-12-01, 2026-12-03 ×2
- **Projects:** coordinator-tla-model
- **Do:** TLC does about 25-35k distinct states a minute here for safety and about 6k with a liveness property; measure an instance's states with invariants only before giving it a shape, and keep one small instance per feature that checks liveness. With 906 MB of RAM, never run two TLC runs, or TLC and `npm test`, at once; a `| tail` hides progress, so write the output to a file.

### Edited paragraphs are left wrapped badly

- **Kind:** gotcha
- **Score:** 2.94 (2026-12-03)
- **Seen:** 2026-11-28, 2026-12-01, 2026-12-02
- **Projects:** nodes-as-machines, fast-local-tests, coordinator-tla-model
- **Do:** after any edit to a paragraph or comment (by hand or by a script), rewrap the whole of it to the file's width and read `git diff` for split lines, overlong lines and stray blank lines.

### A known bug hides every later violation of its configuration

- **Kind:** planning
- **Score:** 2.00 (2026-12-03)
- **Seen:** 2026-12-03 ×2
- **Projects:** coordinator-tla-model
- **Do:** TLC stops at the first violation; when a configuration has a known bug, add instances that can't reach it (no stop) or leave out the property it breaks, so every other property, liveness included, is still checked on that plan; and say in `tla/KNOWN.md` what the bug hides.

### `node --test` refuses a directory and ignores options after the files; a stopped dev server can keep its port

- **Kind:** gotcha
- **Score:** 1.96 (2026-12-03)
- **Seen:** 2026-11-29, 2026-12-02
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** pass test files, not a directory, to `node --test`, and put its options before the files (`node --test <files> --test-reporter=tap` ignores the reporter); after stopping `npm run dev`, check `ss -ltnp` for port 8765 and kill what holds it.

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

### The orchestrator's commits on main stop a fast-forward merge

- **Kind:** planning
- **Score:** 1.00 (2026-12-03)
- **Seen:** 2026-12-03
- **Projects:** coordinator-tla-model
- **Do:** while a task runs, keep its task-file notes uncommitted in the main checkout and commit them with `<project>/<id>: approved` after the merge; otherwise the branch must be rebased and CI run again before `git merge --ff-only`. (`run-project` should say so.)

### A reviewer's claim about the code can be wrong

- **Kind:** review
- **Score:** 1.00 (2026-12-03)
- **Seen:** 2026-12-03
- **Projects:** coordinator-tla-model
- **Do:** a finding about what the code does cites the file and line it read, and the next implementor checks it there before building on it.

### Code kept for a case that never happens

- **Kind:** review
- **Score:** 1.00 (2026-12-03)
- **Seen:** 2026-12-03
- **Projects:** coordinator-tla-model
- **Do:** when a path seems unreachable, put a throwing probe in it and run the full tier of the tests that reach the module; if it never fires, make it an assertion.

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
