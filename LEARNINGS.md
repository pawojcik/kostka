# Learnings

Lessons from earlier projects in `work/`, for every agent that plans, implements or
reviews: what kept coming up in reviews, what cost implementors time, what plans
missed. `fold-learnings` keeps the 20 that were seen most often and most recently. A
group of them that one general rule covers becomes a principle in `AGENTS.md`.

### A worktree agent can't write files in the main checkout

- **Kind:** planning
- **Score:** 19.64 (2026-12-04)
- **Seen:** 2026-11-28, 2026-11-29 ×6, 2026-12-02 ×3, 2026-12-03 ×6, 2026-12-04 ×4
- **Projects:** nodes-as-machines, fast-local-tests, coordinator-tla-model, node-workers-prefetch
- **Do:** an implementor or reviewer in a worktree that the guard refuses a write to the main checkout writes its Log entry (and any new wording of a criterion) to a scratchpad file and names it in its report (`log:`); the orchestrator pastes it in. The guard allows it in some sessions and not others: try once, then fall back, without other workarounds.

### The worktree guard refuses some shell commands

- **Kind:** gotcha
- **Score:** 11.90 (2026-12-04)
- **Seen:** 2026-11-29, 2026-12-01, 2026-12-02, 2026-12-03 ×3, 2026-12-04 ×6
- **Projects:** nodes-as-machines, fast-local-tests, coordinator-tla-model, node-workers-prefetch
- **Do:** run each git command in its own call, without `git -C`, `git add -A`, `&&` or `;` chains; put any script (Python, a CDP script) in a file and run it, rather than a heredoc (the guard refuses heredocs holding `${...}`, `$(...)`, `'` or `os.chdir`); edit files with the Edit tool; stop a process by its pid (`pgrep -x java`), never `pkill -f` (it kills the agent's own shell).

### Node, npx and Java are not on PATH on this machine

- **Kind:** gotcha
- **Score:** 8.66 (2026-12-04)
- **Seen:** 2026-11-28 ×2, 2026-11-29 ×6, 2026-12-01
- **Projects:** nodes-as-machines, coordinator-tla-model
- **Do:** run the type check, tests and build with `PATH=/home/pwojcik/.local/node/bin:$PATH`, and `npm run tla` with `/home/pwojcik/.local/java/bin` added too (a Temurin 21 JRE). An agent can't install them there: the permission check refuses it, so the user does.

### No browser tool for agents; headless Chromium over CDP works

- **Kind:** gotcha
- **Score:** 5.92 (2026-12-04)
- **Seen:** 2026-11-29 ×2, 2026-12-04 ×4
- **Projects:** nodes-as-machines, node-workers-prefetch
- **Do:** check the workbench with headless `chromium --remote-debugging-port` and a small CDP script over Node's WebSocket, kept in a file; start Chromium with `TMPDIR=/dev/shm` and without `--disable-dev-shm-usage` (a full /tmp crashes its renderer), and serve `docs/` with `python3 -m http.server` after `npm run build` (less memory than `npm run dev`); wrap each `Runtime.evaluate` snippet in a function (a `const` stays declared between snippets); read a button's label before clicking it (Preact re-renders it in place).

### Edited paragraphs are left wrapped badly

- **Kind:** gotcha
- **Score:** 5.92 (2026-12-04)
- **Seen:** 2026-11-28, 2026-12-01, 2026-12-02, 2026-12-04 ×3
- **Projects:** nodes-as-machines, fast-local-tests, coordinator-tla-model, node-workers-prefetch
- **Do:** after any edit to a paragraph or comment, rewrap the whole of it to the file's width, run `npm run lint:prose -- main` (it checks the lines changed since `main`), and read `git diff` for split lines, split code spans and stray blank lines.

### Run the local tier here; the full tier runs on CI

- **Kind:** gotcha
- **Score:** 5.77 (2026-12-04)
- **Seen:** 2026-11-28, 2026-11-29 ×5
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** run `npm run test:changed` while you work and `npm run test:changed -- main` before you push; leave `npm test` to the end checks and `npm run test:full` to CI on your task branch, and check its run on your last commit with `gh run watch <run-id> --exit-status`. Run any long command in the foreground with a 600000 ms timeout; if the harness moves it to the background, wait with a blocking `until grep …` loop on its output, never for a notice (an agent once waited 8.5 hours for one that never came).

### TLA+ and TLC don't behave as you'd guess

- **Kind:** gotcha
- **Score:** 4.95 (2026-12-04)
- **Seen:** 2026-12-01, 2026-12-03 ×4
- **Projects:** coordinator-tla-model
- **Do:** in an action, write `IF c THEN TRUE ELSE e` instead of `c \/ e` when `e` is undefined unless `c` is false (TLC evaluates both branches); never write `(*` in a comment (it opens a nested one); bind a large constant once (`X == Y`), since TLC re-evaluates a definition that replaces a constant on every read; don't wrap recursive arguments in `TLCEval`; a .cfg can replace one definition (`Step <- MutStep`), so a variant of the model needs no copy; a step that is always enabled (a stop below its limit) hides a deadlock, so only a liveness property shows a stuck run there; `kill -3` the java process shows where TLC stalls.

### A worktree starts from the pushed main, not the local one

- **Kind:** planning
- **Score:** 4.80 (2026-12-04)
- **Seen:** 2026-11-28, 2026-11-29 ×4
- **Projects:** nodes-as-machines
- **Do:** an implementor checks `git log` first and fast-forwards its empty branch to local `main`; or the orchestrator pushes `main` before starting a task. (`run-project` should say so.)

### TLC on this machine: measure states, and run one at a time

- **Kind:** gotcha
- **Score:** 3.95 (2026-12-04)
- **Seen:** 2026-12-01, 2026-12-03 ×3
- **Projects:** coordinator-tla-model, node-workers-prefetch
- **Do:** TLC does about 25-35k distinct states a minute here for safety and about 6k with a liveness property (on CI about 300-350k and 70k): measure an instance's states with invariants only before giving it a shape, and keep one small instance per feature that checks liveness. With 906 MB of RAM, never run two TLC runs, or TLC and `npm test`, at once. Write TLC's output to a file; `npm run tla` keeps each configuration's progress in `.cache/tla/<name>.out` (CI prints it only when a check fails or is stopped).

### The golden fixture breaks on any change to simulated time, and has no recorder

- **Kind:** gotcha
- **Score:** 3.91 (2026-12-04)
- **Seen:** 2026-11-28 ×2, 2026-12-04 ×2
- **Projects:** nodes-as-machines, node-workers-prefetch
- **Do:** when a change moves simulated time on purpose, expect `test/api/golden.test.ts` to fail, check that only the times changed (mask the numbers and compare), and record the fixture again; a new setting that changes time gets entries keyed apart (`<key> · 2 cores`), and the old ones must stay unchanged. A plan that changes time should say so in the task.

### /tmp on this machine is a small tmpfs, and it fills up

- **Kind:** gotcha
- **Score:** 3.00 (2026-12-04)
- **Seen:** 2026-12-04 ×3
- **Projects:** node-workers-prefetch
- **Do:** put TLC state (`-metadir`, `-Djava.io.tmpdir`), browser profiles and other large scratch output in the worktree's `.cache/` (git ignores it), not in /tmp or the scratchpad; the orchestrator checks `df -h /tmp` between tasks and clears old TLC state folders from the scratchpad. A full /tmp also takes RAM from the tests.

### The Pi's test runs are limited by memory, and drift as tests are added

- **Kind:** gotcha
- **Score:** 2.00 (2026-12-04)
- **Seen:** 2026-12-04 ×2
- **Projects:** node-workers-prefetch
- **Do:** run at most 2 test processes at once on the Pi; state a time only from 3 runs in a row, as a range (it moves by 5-20 s with free memory). When a task adds a test file or a slow case, time it alone and add it to `SLOW_FILES` in `tools/test.ts` if it takes over 2 s; the orchestrator times `npm test` after merges that add tests.

### Trace validation finds ordering bugs the unit tests miss

- **Kind:** gotcha
- **Score:** 2.00 (2026-12-04)
- **Seen:** 2026-12-04 ×2
- **Projects:** node-workers-prefetch
- **Do:** after a change to the coordinator or the workers, let CI run `npm run tla -- --traces`; when a trace is rejected, look first for two actions in one step of the code done in the wrong order (a refill before a skip, ties started out of arrival order) before suspecting the model.

### A known bug hides every later violation of its configuration

- **Kind:** planning
- **Score:** 1.98 (2026-12-04)
- **Seen:** 2026-12-03 ×2
- **Projects:** coordinator-tla-model
- **Do:** TLC stops at the first violation; when a configuration has a known bug, add instances that can't reach it (no stop) or leave out the property it breaks, so every other property, liveness included, is still checked on that plan; and say in `tla/KNOWN.md` what the bug hides.

### `node --test` refuses a directory and ignores options after the files; a stopped dev server can keep its port

- **Kind:** gotcha
- **Score:** 1.95 (2026-12-04)
- **Seen:** 2026-11-29, 2026-12-02
- **Projects:** nodes-as-machines, fast-local-tests
- **Do:** pass test files, not a directory, to `node --test`, and put its options before the files (`node --test <files> --test-reporter=tap` ignores the reporter); after stopping `npm run dev`, check `ss -ltnp` for port 8765 and kill what holds it.

### An interrupted task leaves partial work that may be wrong

- **Kind:** planning
- **Score:** 1.92 (2026-12-04)
- **Seen:** 2026-11-28, 2026-11-29
- **Projects:** nodes-as-machines
- **Do:** when resuming, read the task files' status and Log to see where it stopped; treat a worktree's uncommitted changes as a draft: read the diff, and run the whole suite before building on it.

### A TLC counterexample may not be reachable in the simulation as it stands

- **Kind:** planning
- **Score:** 1.00 (2026-12-04)
- **Seen:** 2026-12-04
- **Projects:** node-workers-prefetch
- **Do:** when a criterion asks to reproduce a model's counterexample in the simulation, plan for the model's steps being finer than the code's; find a reachable case first (a scratch search over stops and sizes) and state that one.

### Scenario tests need the cost model and conditions, not step counts

- **Kind:** gotcha
- **Score:** 1.00 (2026-12-04)
- **Seen:** 2026-12-04
- **Projects:** node-workers-prefetch
- **Do:** use `cpu: "model"` in scenario tests and searches; stop a node when a condition on `events` holds, not after n `step()` calls; make one split slow with `io: "slow"` and a large file of strings that don't compress.

### A push during a GitHub outage may start no CI run

- **Kind:** gotcha
- **Score:** 1.00 (2026-12-04)
- **Seen:** 2026-12-04
- **Projects:** node-workers-prefetch
- **Do:** after a push, check that a run for the full sha appears; if not, push again (or `gh run rerun` a cancelled one).

### A mechanical finding that recurs gets a check, not a reminder

- **Kind:** planning
- **Score:** 1.00 (2026-12-04)
- **Seen:** 2026-12-04
- **Projects:** node-workers-prefetch
- **Do:** when the same mechanical finding (a wrap, a format, a name) comes back in two tasks, add a cheap check that runs before the push and on CI, limited to the changed lines, as an ad hoc task.
