---
id: 01-runner-and-scan-model
status: todo
depends_on: []
origin: planned
---

# 01: The runner, and a model of a scan query

## Goal

`npm run tla` model-checks a first slice of the model: a query that scans files into a
gather and reports the result, with workers, queues, the event queue, node stops and
recovery of queued splits. The runner, Java on this machine, the CI job and the
mechanism for known bugs all work. Serves G1 and G3, and starts G4.

## Context

Read the whole spec (`work/coordinator-tla-model/spec.md`), above all **The model**,
**Running it**, **Bugs the check finds** and **Workbench and docs**. Start from
`src/engines/kostka/coordinator/coordinator.ts` (`on`, `schedule`, `ready`,
`dispatch`, `fill`, `splitDone`, `splitFailed`, `workerGone`, `complete`) and
`coordinator/state.ts`; `src/engines/kostka/sim.ts` for how events are delivered and
lost; `tools/build.mjs` for how a tool script looks; `.github/workflows/deploy.yml`.

This task's slice of the model:

- constants for the plan, shaped as the spec says, so later tasks extend them rather
  than replace them; this task needs only pipelines that read files and write to a
  gather or the result;
- state and steps: `Ready` (file splits only), `Dispatch`, `Run`, `Receive`
  (`SplitDone`, `SplitFailed` with an error, ignoring old attempts and gone workers),
  `StopNode`, `WorkerGone` handled (requeue; lose outputs; recover a done split whose
  lost output is still needed), `Fail`, and completion (seal, release, done);
- properties: `TypeOK`, `NoDuplicateResult`, `ExactlyOnce`, `QueuesBounded`,
  `Terminates`;
- `tla/MCScan.cfg`: a scan into a gather, then the result pipeline reading the gather;
  2 workers on 2 nodes, 3 files, 1 stop.

Java: install a Temurin JRE (17 or newer, aarch64) under `~/.local/java`, the way Node
is under `~/.local/node`, and add a learning to this project's `learnings.md` saying
to run with `PATH=/home/pwojcik/.local/java/bin:$PATH`. Pin `tla2tools.jar` (a
released version, with its SHA-256) in `tools/tla.mjs`.

## Acceptance criteria

1. `npm run tla` downloads the pinned `tla2tools.jar` into `.cache/tla/` once (a second
   run downloads nothing), runs TLC on every `tla/MC*.cfg`, and prints for each the
   configuration, the distinct states and the time; `MCScan` passes every property
   named above in under 5 minutes on this machine. Checked by: running it twice.
2. `npm run tla -- MCScan` runs only that configuration. Checked by: running it.
3. Each property is reached: TLC's output for `MCScan` lists every invariant and
   property above as checked, and the model reaches a state with a node stopped and a
   split at attempt 2. Checked by: the TLC output, and a temporary invariant that says
   "no split reaches attempt 2" fails.
4. Without `java` on `PATH`, `npm run tla` exits non-zero with a message that says
   Java 17 or newer is needed and where to get it. With a `tla2tools.jar` in
   `.cache/tla/` whose SHA-256 differs from the pinned one, it refuses to run it and
   says how to fix it (delete the file). Checked by: running both.
5. A known bug listed in `tools/tla.mjs` (a property and a configuration) makes the run
   pass and print it when TLC reports exactly that violation, and fail when TLC reports
   no violation for it or another one. `tla/KNOWN.md` exists, says what it is for, and
   lists any bug found (or says there is none). Checked by: running with a temporary
   entry against a temporary broken copy of the model, and without the broken copy.
6. `.github/workflows/deploy.yml` has a `tla` job (setup-java, Temurin 21) that runs
   `npm run tla`, and `build` needs both `test` and `tla`. `npm test` neither needs Java
   nor runs TLC. `.cache/` is in `.gitignore`. Checked by: the workflow file and running
   `npm test` with no `java` on `PATH`.
7. `README.md` has the section `## The model (tla/)` after `### Recovery` with: why a
   model, what it leaves out, the state and the steps of this slice (with the diagram
   of a split's states), each property of this slice by name and what bug it would
   catch, how to run it, and how known bugs are recorded. Layout lists `tla/` and
   `tools/tla.mjs`; Tests says what `npm run tla` checks. `AGENTS.md` has the command and
   the rule from the spec's **Workbench and docs**. Checked by: review.
8. The type check and `npm test` pass; `npm run build` succeeds.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
