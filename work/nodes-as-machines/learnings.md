# Learnings: nodes-as-machines

### Node and npx are not on PATH on this machine

- **Kind:** gotcha
- **Seen:** 2026-11-28 (01, 02), 2026-11-29 (03, 04, 06, 07, 08, 09)
- **Evidence:** 09 round 1 too. 08 round 1 too. 07 round 1 too. 06 round 1 too. implementor reports of 01 to 04, round 1.
- **Do:** run the type check, tests and build with `PATH=/home/pwojcik/.local/node/bin:$PATH`.

### The full test suite takes 5 to 10 minutes

- **Kind:** gotcha
- **Seen:** 2026-11-28 (01), 2026-11-29 (03, 04, 06, 07)
- **Evidence:** 07: about 5.5 minutes. 06: 5 to 9 minutes. implementor reports of 01, 03 and 04; in 04 a run started mid-edit failed on moved imports.
- **Do:** run `npm test` in the background, don't edit files while it runs, and run the test files you changed directly while you work.

### The golden fixture breaks on any change to simulated time, and has no recorder

- **Kind:** gotcha
- **Seen:** 2026-11-28 (01, 02)
- **Evidence:** 01 round 1: all 162 golden tests failed on their digests of every step's simulated ms; the implementor recorded `test/fixtures/golden-kostka.json` again with a throwaway script. 02 round 1: 48 failures, recorded again the same way (`goldenOf` over `GOLDEN_CASES`, 1-space indent, trailing newline); 4 queries without ORDER BY changed row order.
- **Do:** when a change moves simulated time on purpose, expect `test/api/golden.test.ts` to fail, check that only the times changed (the step counts are the same), and record the fixture again. A plan that changes time should say so in the task.

### A worktree agent can't write files in the main checkout

- **Kind:** planning
- **Seen:** 2026-11-28 (01), 2026-11-29 (03, 04, 06, 07, 08, 09)
- **Evidence:** 09 round 1: the same. 08 round 1: the same. 07 round 1: the same. 06 round 1: the same. 03 and 04 round 1: the same; the orchestrator pasted it. 01 round 1: the sandbox refused the implementor's edit of its task file in the main checkout; its Log entry came back in the report, and the orchestrator pasted it.
- **Do:** an implementor in a worktree returns its Log entry in its report, and the orchestrator writes it to the task file. (`implement-task` and `run-project` should say so.)

### A worktree starts from the pushed main, not the local one

- **Kind:** planning
- **Seen:** 2026-11-28 (01), 2026-11-29 (06, 07, 08, 09)
- **Evidence:** 09: again from `1b72c9f`; fast-forwarded to `main` (`5f09e10`). 08: again from `1b72c9f`; fast-forwarded to `main` (`5be094c`). 07: again from `1b72c9f`; reset to `main` (`19cb0d8`). 06's worktree was made from `1b72c9f` again; the implementor reset it to local `main` (`b4b0dab`) before starting. 01's worktree was based on `1b72c9f` (origin/main), while local `main` had the plan commit `5f1411b` on top, so the branch can't be merged with `--ff-only`.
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
- **Seen:** 2026-11-28 (01, 02), 2026-11-29 (04, 05, 06, 07, 09)
- **Evidence:** 09 review round 1, finding 1: the unit test checked only the series' maximum, so a clear stamped before the stop (levels 0 from 6 to 10 ms instead of 2 MB) went unseen. 07 review round 1, finding 1: `Node.now` changed to always return the loop's time left all 17 metrics tests green. 06 review round 1, finding 1: `MapOutputTracker.lostWith` comparing by node instead of executor left every test green (the helper set node = executor). 05 review round 1, finding 1: putting back the old `drain()` line (events sent from the worker id, not its node) left every test green. 04 review round 1, finding 2: `ExecutorMemory.grow` replaced by a bare return left every test green. 02 review round 1, finding 1: adding a unit's peers to the step's touched nodes had no test; removing it left every test green while 1 in 3 steps showed stale holder frames. 01 review round 1, finding 1: forgetting old bookings (`Node.forget`, called by the loop) had no test; removing the call left every test green.
- **Do:** for each rule the code enforces (an invariant, a call that must happen), write the test that fails when the rule is removed, and try removing it. For the simulation's history, check the rule at every step (`e.state(i)`), not only in the final state.

### An interrupted task leaves partial work that may be wrong

- **Kind:** planning
- **Seen:** 2026-11-28 (02), 2026-11-29 (05)
- **Evidence:** 05: the session ended after the implementor's round 2 commit and before its review; the task file's status (`in-review`) and Log were enough to resume with a fresh reviewer. 02's first implementor stopped with the orchestrator session, leaving uncommitted changes; the resumed implementor found a bug in them (`Unit.transfer` looped on a stale start when the reader's network in was busy), which only the Spark tests caught.
- **Do:** when resuming from a worktree, treat its uncommitted changes as a draft: read the diff, and run the whole suite before building on it.

### `rowsBytes` is a sampled estimate, so sizes don't add up across calls

- **Kind:** gotcha
- **Seen:** 2026-11-28 (02)
- **Evidence:** implementor report of 02: a test that summed bytes across transfers didn't match; it used a query with an empty result and no join instead.
- **Do:** don't assert that byte counts from separate `rowsBytes` calls sum to a total; assert on cases where the estimate is exact.

### A grep for a renamed setting misses its shorthand uses

- **Kind:** gotcha
- **Seen:** 2026-11-29 (03)
- **Evidence:** implementor report of 03: tests passed `cluster: { workers }` (shorthand property), which a grep for `workers:` missed.
- **Do:** when renaming a setting, grep for the bare name too, and let the type check (an unknown key refused) find the rest.

### A new domain class tested only through the engines

- **Kind:** review
- **Seen:** 2026-11-29 (03)
- **Evidence:** 03 review round 1, finding 1: `Cluster` had no test file of its own; its error branches and per-node settings were never checked, though the engine tests ran through it.
- **Do:** every new module in `src/` gets its own test file in `test/` that checks its contract directly: each method, each error and its message.

### The worktree guard refuses some shell commands

- **Kind:** gotcha
- **Seen:** 2026-11-29 (04)
- **Evidence:** implementor report of 04: compound commands that mention git were refused; `pkill -f <pattern>` killed its own shell (exit 144) because the command's text held the pattern.
- **Do:** run git commands on their own; stop a server by its pid, not `pkill -f`.

### Comments still name a file or a job that moved

- **Kind:** review
- **Seen:** 2026-11-29 (04)
- **Evidence:** 04 review round 1, finding 1: `src/cluster/config.ts`'s header still said "memory.ts decides what spills" after memory.ts became account.ts and spilling moved to the engines.
- **Do:** after renaming a file or moving a responsibility, grep `src/` and `README.md` for the old file name and for the job's words, and fix every comment that still says the old thing.

### Tests with one runner per node hide a runner id used as a node id

- **Kind:** gotcha
- **Seen:** 2026-11-29 (05, 06)
- **Evidence:** 06: Spark's sim.ts made the same mistake (executor events sent from the node with the executor's number); with 2 executors per node the driver failed with "task ... ended twice". implementor report of 05: `fetch()` in kostka's unit-context.ts and `loop.send` in sim.ts's drain() passed a worker id where a node id belonged; every test passed while there was one worker per node.
- **Do:** when two kinds of id can be equal (runner and node, task and partition), test with a setup where they differ (2 workers per node), and name parameters by their kind.

### A criterion stated a number the code never produced

- **Kind:** planning
- **Seen:** 2026-11-29 (05, 06)
- **Evidence:** 06's criterion 1 said 12 shuffle partitions for 12 slots; "auto" is 2 per slot (24). 05's criterion 1 said "plans 6 partitions" for 6 workers; "auto" has always been 2 per worker (12). The implementor reworded it.
- **Do:** when a criterion names a number the code derives, check how the code derives it before writing the task.

### A test loop that never reaches the case it is for

- **Kind:** review
- **Seen:** 2026-11-29 (09, 05)
- **Evidence:** 09: a stop after the first step comes at t = 0 (the loop is still at 0), so a test that stops at the first chance only checks that everything is cut; the engine test stops at many steps and asserts one of them had work booked past t. 05 review round 1, finding 2: the recovery test chose the node as `at % 2` with `at += 4`, always 0, so node 1 was never stopped.
- **Do:** when a test loops over cases, assert (or print once) that every case you meant is reached.

### No browser tool for agents; headless Chromium over CDP works

- **Kind:** gotcha
- **Seen:** 2026-11-29 (06, 08)
- **Evidence:** implementor reports of 06 and 08: the Chrome extension was missing; both drove `/usr/bin/chromium --remote-debugging-port` with a small CDP script over Node's global WebSocket. 08 also found that `npm run dev` copies `style.css` only when the worker bundle rebuilds.
- **Do:** check the workbench with headless Chromium over CDP; restart `npm run dev` after a change to the CSS alone.

### A failure's effect on what the node shows was planned in no task

- **Kind:** planning
- **Seen:** 2026-11-29 (08)
- **Evidence:** 08 review round 1, note 3: a stopped node still showed disk used, and its charts ran past the stop, against the spec's "every block … is gone". Neither 04 (accounts) nor 07 (metrics) had a criterion for a stopped node; ad hoc task 09 was added.
- **Do:** when a spec states what a failure does, give each task that builds a part of the state (accounts, metrics, frames) a criterion for that state after the failure.

### Two tabs copy the same derivation of a runner's numbers

- **Kind:** review
- **Seen:** 2026-11-29 (08)
- **Evidence:** 08 review round 1, finding 1: kostka's Workers tab copied Spark's Executors tab's `timeOf`, untested in both.
- **Do:** when a second view needs a computation another view has, move it into one function with no DOM and test it in `test/ui/`.

### `node --test` on a directory fails; a stopped dev server can keep its port

- **Kind:** gotcha
- **Seen:** 2026-11-29 (08)
- **Evidence:** implementor report of 08 round 2: `node --test test/ui/` failed with "test failed"; a TaskStop on `npm run dev` left `node tools/build.mjs --serve` holding port 8765.
- **Do:** pass test files, not a directory, to `node --test`; after stopping `npm run dev`, check `ss -ltnp` for port 8765.

### An agent waiting on a background job that is gone stalls with no sign

- **Kind:** gotcha
- **Seen:** 2026-11-29 (09)
- **Evidence:** 09's round 1 reviewer started a background job at 13:15, then waited for a notice that never came; no process was running, and it did nothing until the orchestrator woke it at 21:45 (8.5 hours lost). The orchestrator had told the user it was still running without checking.
- **Do:** agents run `npm test` in the foreground with a 600000 ms timeout (the harness may still move it to the background after 180 s: then wait with a blocking `until grep …` loop on its output, as 09's implementor did in round 2). The orchestrator, when an agent has been quiet for long, checks its transcript's last change and the running processes before saying it is working.
