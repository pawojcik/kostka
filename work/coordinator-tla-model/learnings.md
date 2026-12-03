# Learnings

### Java is not on PATH on this machine

- **Kind:** gotcha
- **Seen:** 2026-12-01
- **Evidence:** the report of 01-runner-and-scan-model, round 1.
- **Do:** run `npm run tla` with `PATH=/home/pwojcik/.local/java/bin:$PATH` (a Temurin 21
  JRE for aarch64, kept the way Node is under `~/.local/node`). `npm test` needs no Java.
  An agent can't install it there: the permission check refuses it, so the user
  installs it (done on 2026-12-01).

### TLC with a liveness property is 3 times slower than safety alone, and the SD card is slow

- **Kind:** gotcha
- **Seen:** 2026-12-01
- **Evidence:** the report of 01-runner-and-scan-model, round 1.
- **Do:** measure a configuration's states with invariants only first (a temporary cfg
  with `INIT Init` / `NEXT Next`, no PROPERTIES); with `Terminates` checked, expect about
  60-80k distinct states a minute on this Pi, so keep each configuration under ~150k
  states to stay under 5 minutes. A step that can happen at any time (an error, a stop)
  multiplies the states: check such steps in configurations of their own.

### TLC evaluates both sides of a disjunction in an action

- **Kind:** gotcha
- **Seen:** 2026-12-01
- **Evidence:** the report of 01-runner-and-scan-model, round 1.
- **Do:** in an action, write `IF c THEN TRUE ELSE e` instead of `c \/ e` when `e` is
  undefined unless `c` is false (TLC treats `\/` in an action as a branch and evaluates
  both). Negative constants need `EXTENDS Integers`.

### The worktree guard refuses compound shell commands

- **Kind:** gotcha
- **Seen:** 2026-12-01
- **Evidence:** the report of 01-runner-and-scan-model, round 1.
- **Do:** `cd <worktree> && sed …`, `export PATH=… ; …`, and `pkill -f <pattern>` (it
  kills the shell that runs it) are refused or misfire; use the Edit tool, `PATH=… cmd`
  on one command, and `pgrep -x java` to find TLC.

### A README paragraph left wrapped badly after an edit

- **Kind:** review
- **Seen:** 2026-12-01 (01)
- **Evidence:** review of 01 round 1 (finding 2: README's Tests paragraph on `npm run tla`).
- **Do:** after editing a README paragraph, rewrap it whole to the file's width and read the diff.

### Liveness checking costs 4 to 5 times more per state; size instances by measuring

- **Kind:** planning
- **Seen:** 2026-12-03 (02)
- **Evidence:** the report of 02-buffers-owners-lineage, round 1: `MCShuffleJoin` with
  `Terminates` was at 27,000 of 60,717 states after 8 minutes.
- **Do:** on this Pi TLC does about 25-35k distinct states a minute for safety and about
  6k with liveness; a plan names an instance's files and workers only after measuring
  its states, and keeps one small instance per feature that checks `Terminates`.

### Cutting an instance to fit the time limit lost the case a property is for

- **Kind:** review
- **Seen:** 2026-12-03 (02)
- **Evidence:** review 1 of 02: with one build file, every buffer read whole had one
  output per partition, so the check that a build side is complete could never fail.
- **Do:** when shrinking an instance, keep at least one instance where each property can
  fail (two outputs where a check waits for all of them), and show it with a mutation.

### A deadlock check is no fallback for liveness while a stop is enabled

- **Kind:** review
- **Seen:** 2026-12-03 (02)
- **Evidence:** review 1 of 02.
- **Do:** a step that can always happen (a stop below `MaxStops`) hides a deadlock; only
  `Terminates` shows a stuck query there.

### A temporary invariant can show that a guard is implied by another

- **Kind:** review
- **Seen:** 2026-12-03 (02)
- **Evidence:** review 2 of 02: a one-symbol mutation of `Blocked` could not be caught,
  because `Recover` re-runs the producer in the same step; an invariant showed the
  output check is implied by the producer check.
- **Do:** when a mutation survives, state why as an invariant and let TLC check it,
  instead of arguing it in the Log.

### The orchestrator's commits on main stop a fast-forward merge

- **Kind:** planning
- **Seen:** 2026-12-03 (02)
- **Evidence:** task 02: the task file was committed to `main` at each round, so the
  approved branch had to be rebased and CI run again before `git merge --ff-only`.
- **Do:** while a task runs, keep its task-file notes uncommitted in the main checkout
  and commit them with `<project>/<id>: approved` after the merge.

### `(*` inside a TLA+ comment opens a nested comment

- **Kind:** gotcha
- **Seen:** 2026-12-03 (02)
- **Evidence:** the report of 02, round 1: `count(*)` made the module unparsable.
- **Do:** don't write `(*` in TLA+ comments (write `count(star)` or rephrase).

### A known bug hides every later violation of its configuration

- **Kind:** planning
- **Seen:** 2026-12-03 (03) ×2
- **Evidence:** the report of 03, round 1 and review 1: TLC stops at the first
  violation, so `MCLimit` explored 2,400 states, and `Terminates` was never checked on
  a plan with a `Limit` until `MCLimitLive` was added.
- **Do:** when a configuration has a known bug, add instances that cannot reach it (no
  stop) or leave out the property it breaks, so every other property, `Terminates`
  included, is still checked on that plan; say in `KNOWN.md` what the bug hides.

### A guard that can't fire is found by a mutation, not by reading

- **Kind:** review
- **Seen:** 2026-12-03 (03)
- **Evidence:** review 1 of 03: removing a completion step left `MCLimitSafety` passing.
- **Do:** for each new property, break the step it guards in a scratch copy and check
  that some configuration reports it.

### A TLC configuration can override one definition, so a mutation needs no copy

- **Kind:** gotcha
- **Seen:** 2026-12-03 (04)
- **Evidence:** the report of 04, round 1.
- **Do:** write a mutation as a module that EXTENDS an instance and defines the broken
  step, with `Step <- MutStep` in its .cfg; run TLC from `tla/`. A step the model never
  takes (an old attempt's event after a stop) needs a second change that lets it happen.

### Run one TLC at a time on this Pi

- **Kind:** gotcha
- **Seen:** 2026-12-03 (04)
- **Evidence:** the report of 04, round 1 (906 MB of RAM).
- **Do:** never run TLC and `npm test` together, nor two TLC runs; with `-workers auto`
  the state count at which a violation is found varies between runs, the property does
  not.

### A criterion's setup was never run before it was written

- **Kind:** planning
- **Seen:** 2026-12-03 (05)
- **Evidence:** task 05's criterion 1 stopped a node after 10 steps; that run has no
  `SplitFailed`, so "every kind appears" could not hold. 40 was the first that did.
- **Do:** when a criterion asks a run to show some events, run that setup while
  planning and pick the step from what it shows.

### A reviewer's claim about the code can be wrong; check it at the line

- **Kind:** review
- **Seen:** 2026-12-03 (05)
- **Evidence:** review 1 of 04 said the coordinator checks only the attempt;
  `Coordinator.on` also drops events from a gone worker (task 05, confirmed by its
  review).
- **Do:** a finding about what the code does cites the file and line.

### Code kept for a case that never happens

- **Kind:** review
- **Seen:** 2026-12-03 (05)
- **Evidence:** review 1 of 05: an `ignored` path and field in the trace that no run
  reached, found with a throwing probe.
- **Do:** when a path seems unreachable, put a throwing probe in it and run the full
  tier of the tests that reach the module; if it never fires, make it an assertion.


### A bad fixture was rejected for another reason than the rule it is for

- **Kind:** review
- **Seen:** 2026-12-03 (06) ×2
- **Evidence:** review 1 of 06: `dispatch-lost` was rejected at the right record, but
  with the blocked rule removed it still was; the implementor's next version was
  rejected for a full queue.
- **Do:** a fixture that must be rejected is checked by removing the rule it is for
  in a scratch copy and seeing it accepted; a mutation that must be caught, likewise.

### TLC re-evaluates a definition that replaces a constant, and TLCEval can slow it

- **Kind:** gotcha
- **Seen:** 2026-12-03 (06)
- **Evidence:** the report of 06, round 1: a trace constant computed on every read;
  `TLCEval` in `Recover`'s recursion made `MCShuffleJoinLive` take 10+ minutes.
- **Do:** bind a large constant once (`TheTraces == Traces`); don't wrap recursive
  arguments in `TLCEval`; to see where TLC stalls, `kill -3` the java process.
