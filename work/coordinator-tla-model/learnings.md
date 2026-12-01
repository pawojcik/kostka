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
