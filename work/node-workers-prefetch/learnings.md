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
- **Seen:** 2026-12-04 (01, 02, 09)
- **Evidence:** 01 round 1 (a header comment on how CI runs the tests), 02 round 1 (the old Limit rule in README, a TLA comment, an MC header and a trace check's text).
- **Do:** after changing a rule, grep the whole repo (README, `tla/`, `tools/`, `src/`, comments and messages) for the words that described the old rule, not only for the names you changed, and fix every hit. Grep for the idea in several wordings, not one phrase ("workers per node", "3 workers on each of 2 nodes" both described the removed setting).

### /tmp on the Pi is a small tmpfs shared with other sessions

- **Kind:** gotcha
- **Seen:** 2026-12-04 (03, 04, 08)
- **Evidence:** 08 round 1: /tmp was 100% full, 240 MB of it earlier tasks' TLC state folders in the session scratchpad; the orchestrator deleted them. 03 round 1: /tmp (454 MB) filled up with other sessions' scratchpads and TLC probes failed. 04 round 1: headless Chromium's renderer crashed on the first Step of any query (on main's build too), because it put its shared memory in the full /tmp.
- **Do:** put TLC probes and other large scratch output in the worktree's `.cache/` (git ignores it), with `-Djava.io.tmpdir` pointing there, and TLC's `-metadir` too; the orchestrator clears TLC state folders from the scratchpad after each task. Start headless Chromium with `TMPDIR=/dev/shm` and without `--disable-dev-shm-usage`; serve `docs/` with `python3 -m http.server` (less memory than `npm run dev`).

### A push during a GitHub outage may start no CI run

- **Kind:** gotcha
- **Seen:** 2026-12-04 (03)
- **Evidence:** 03 round 1: pushes during API 502s started no runs.
- **Do:** after a push, check that a run for the full sha appears; if not, push again (or `gh run rerun` a cancelled one).

### A limit's check is shown on a case that can't break it

- **Kind:** review
- **Seen:** 2026-12-04 (03, 05)
- **Evidence:** 05 round 1: the worker's limit counted only queued splits, and no test sent work while a split was running; swapping the coordinator's order of ready pipelines failed no test, since every test made them ready at once. 03 round 1 finding 1: `QueueTooDeep` ran on `MCScan`, whose pipelines never run at the same time, so nothing showed `QueuesBounded` catches a per-pipeline count.
- **Do:** for each rule a property guards, have a mutation (or test) on an instance where the old, wrong behaviour can actually happen; say in the Log which instance reaches it.

### Measured times stated from one run

- **Kind:** review
- **Seen:** 2026-12-04 (03)
- **Evidence:** 03 round 1 finding 3: a CI time of 4 min 6 s was 5 min 15 s on the next run.
- **Do:** give a time from CI or the Pi as a range over at least two runs ("about 4 to 5 minutes").

### A rewrap that moves an overlong line instead of removing it

- **Kind:** review
- **Seen:** 2026-12-04 (03 rounds 1 and 2, 04 round 1); ad hoc task 11 adds a check for it
- **Evidence:** 03 round 2 finding: the rewrap of round 1's finding 2 left lines of 115 and 124 characters.
- **Do:** after rewrapping, run `awk 'length > 91 {print FILENAME": "FNR}'` on the files and check that no line you edited is printed. A CI check of prose line width (README, comments) would end this kind of finding; worth an ad hoc task if it comes back again.

### A setting that changes simulated time needs its own golden entries

- **Kind:** gotcha
- **Seen:** 2026-12-04 (04)
- **Evidence:** 04 round 1: running the golden queries on 2 cores changed 62 of 81 digests' times and one step count.
- **Do:** key the new configuration's golden entries apart (`<key> · 2 cores`) and check that every entry of the old configuration is unchanged.

### A docs claim true only under a simplification the docs don't state

- **Kind:** review
- **Seen:** 2026-12-04 (04)
- **Evidence:** 04 round 1, finding 1: "the running splits share the node's memory", while splits run atomically and never hold state at the same moment.
- **Do:** when the docs describe what a new setting makes concurrent, check what the simulation really interleaves, and state the simplification where the claim is made.

### A finding kind that recurs gets a check, not a reminder

- **Kind:** planning
- **Seen:** 2026-12-04 (11)
- **Evidence:** unwrapped prose sent 03 and 04 back despite a self-review line asking for a rewrap; ad hoc task 11 adds a check on the changed lines.
- **Do:** when the same mechanical finding comes back in two tasks, add a cheap check that runs before the push and on CI, limited to the changed lines.

### `gh run view --log-failed` is empty while other jobs still run

- **Kind:** gotcha
- **Seen:** 2026-12-04 (11)
- **Evidence:** 11 round 1: a failed job's log showed nothing until the run finished.
- **Do:** read a failed job's log at once with `gh api repos/<owner>/<repo>/actions/jobs/<job-id>/logs`.

### A new thread per node breaks tests that count threads or units

- **Kind:** gotcha
- **Seen:** 2026-12-04 (06)
- **Evidence:** 06 round 1: the prefetch thread made tests that count a node's threads or look for split units fail; they had to filter out the prefetch units.
- **Do:** when a change adds a kind of thread or unit to a node, grep the tests for code that counts threads or picks units by position, and make them select by kind.

### A trace of the real code finds ordering bugs the unit tests miss

- **Kind:** gotcha
- **Seen:** 2026-12-04 (05, 07)
- **Evidence:** 05 round 1: traces showed a worker started tied splits out of arrival order. 07 round 1: traces showed `splitDone` refilled a worker with a split never sent before it skipped the splits a Limit no longer needed.
- **Do:** after a change to the coordinator or the workers, run `npm run tla -- --traces` (or let CI), and when a trace is rejected, look for an order of two actions in one step in the code before suspecting the model.

### A new public method or state field is tested only through the simulation

- **Kind:** review
- **Seen:** 2026-12-04 (06, 07)
- **Evidence:** 06 round 1: the Workers state's `reading` flag had no test. 07 round 1: `WorkerNode.copiesOf` had no unit test of its branches.
- **Do:** list each public function, method and state field the diff adds, and name the unit test of each branch (now in `implement-task`'s self-review).

### A time budget erodes as later tasks add tests

- **Kind:** planning
- **Seen:** 2026-12-04 (12)
- **Evidence:** task 10 brought `npm test` to about 43 s; six tasks later it took 61-66 s (65 more tests, golden entries for 2 cores), and nobody saw it until the project's end check.
- **Do:** when a task adds a test file or a slow case, time `npm test` once before reporting and add the file to `SLOW_FILES` if it takes over 2 s; the orchestrator times `npm test` after each merge that adds tests.
