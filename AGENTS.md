# Working on kostka

kostka is a small OLAP engine for learning: SQL over Parquet files, compiled and
optimized, then planned and run by an engine on a simulated cluster (kostka's own:
pipelines, a coordinator and workers; or a Spark-style one: stages, a driver and
executors), with a browser workbench in `docs/`. Its purpose is to be understood, so clarity beats cleverness and
speed. `README.md` is the spec: the layout, every phase and the workbench.

Keep this file short and true: if you find something here stale or wrong, fix it.

## Principles

- **Modules by purpose:** parser, analyzer, optimizer, planner, coordinator, worker,
  storage; each engine's own (kostka's coordinator and workers, Spark's driver and
  executors). Not by kind (no `utils/`, `types/`, `helpers/` grab bags).
- **Narrow and deep:** a module hides a lot behind a small interface.
- **Depend on interfaces:** a module uses another only through its minimal public
  interface, never its implementation details. Layers import only from layers above
  them (Layout in `README.md`).
- **Onion architecture:** domain objects in the middle, physical infrastructure (IO,
  storage, transport, threads, clocks, the simulation) outside, behind interfaces the
  domain defines. In an engine, the scheduler and the nodes' runners are the domain
  (`engines/kostka/`: the coordinator and workers; `engines/spark/`: the driver and
  executors): they talk only by commands and events, share no mutable objects, and
  know nothing of time or transport; `cluster/` and each engine's `sim.ts` are
  infrastructure that real IO could replace. The shared layers never import an
  engine: they use `execution/engine.ts`; the engines never import each other, and
  what both need lives in `core/`.
- **Domain objects are unit-testable** without the infrastructure (no files, no
  simulation).
- No abstraction until a second use needs it.
- **Assert what must hold** (from TigerStyle): domain code checks its preconditions,
  postconditions and invariants as it runs (a split runs on one worker at a time; a
  buffer is released only after all its readers are done). Where a fact crosses a
  boundary, check it on both sides: when it is sent and when it is received, when it is
  written and when it is read. A failed assertion is a bug, not a `KostkaError`: it
  stops the query with a message that says what broke.
- **Bound everything:** every queue, buffer, retry count and loop has a stated limit.
  Reaching the limit is a clear error, never a hang. A run that stops making progress
  is an error too.
- **Deterministic:** the engines and the simulation read no clock and no randomness of
  their own. The same query, data, settings and seed give the same run, step for step.

## Work

Every change is planned and run as work in `work/<name>/`:

- `plan-work`: discuss a proposal with the user until the plan is clear. A **project**
  gets `spec.md` (goals, non-goals, design with Mermaid diagrams, exit criteria); a
  small change is a **single task**.
- `plan-tasks`: split a project's spec into `tasks/NN-<slug>.md`, each with one goal
  and falsifiable acceptance criteria, depending on each other as a DAG.
- A plan states a number (a count, a time target, the step at which a run shows an
  event, the size of a model's instance), how a change shows in simulated time (what
  each operator involved charges in `core/cost.ts`), or a remedy only after checking
  how the code derives it, or running and measuring it: when a spec sets a target,
  its first task measures before the plan names the fixes.
- `run-project`: the orchestrator. It runs implementors (`implement-task`) in their
  own worktrees and fresh reviewers (`review-task`) until each task is approved, with
  no human approval, and keeps notes in the task files, `stats.md` and
  `learnings.md`. At the end it writes ADRs and runs `fold-learnings`.
- `fold-learnings`: merges a project's learnings into `LEARNINGS.md` (the top 20) and
  promotes a group that generalizes into a principle here.

Read `LEARNINGS.md` with this file. **Don't read `work/` by default:** read only the
project you are working on. `plan-work` may look at other projects for precedent;
execution never does.

`adr/NNNN-short-name.md` records the significant changes (a new concept, protocol,
module boundary, or a change to how the engine works) that finished projects made, as
built. Don't read ADRs by default. Before changing code, `grep -l <path> adr/` and
read the ones that concern it.

## Workflow

- Work on `main` unless asked otherwise. Commit and push only when asked; asking for
  a project to be run (`run-project`) is asking for its commits and its push.
- Before a significant change, agree on a plan with `plan-work` first.
- Leave `data/` and `.venv/` alone. Delete only what you were asked to delete.
- No new dependencies without asking.
- What to run when: the local tiers here, the full tiers on CI, which is faster than
  this machine. `npm run test:changed` while you work; the type check,
  `npm run test:changed -- main` and `npm run lint:prose -- main` before you push;
  `npm run tla` (the model's local tier) when the model or the protocol changes. CI
  runs the full tiers of the tests and of the model checks, as parallel jobs. A task
  pushes its branch to `task/<project>/<task-id>` at checkpoints
  (`git push -f origin HEAD:refs/heads/task/<project>/<task-id>`), goes on working,
  and checks the run of its last commit (`gh run list --branch … --commit <full sha>`,
  `gh run watch <run-id> --exit-status`); it reads a failure with
  `gh run view <run-id> --log-failed`.
- Done means: the type check and `npm test` pass, CI passed on the last commit (the
  type check and the full tiers of the tests and of `npm run tla`), `README.md` (and a
  tutorial in `src/ui/app/tutorial.tsx`, if it shows what changed) is updated in the
  same change, and workbench changes were checked in a browser (load data on the
  Tables tab first).
  A task merges into `main` only with a green CI run on its last commit.

## Commands

- `npm test`: the local tier of the tests, about 52 to 56 s here, under a minute
  (`tools/test.ts`; TypeScript run directly by Node 24+). `npm run test:full`: every
  case of every test, as CI runs them (see `README.md`, Tests); about 6 minutes here,
  so leave it to CI.
- `npm run test:changed` (`-- <commit>` to compare with one other than `HEAD`): only
  the test files whose imports reach a changed file, in the local tier. Run it while
  you work; run `npm test` before you push.
- `npx tsc --noEmit -p . --noUnusedLocals --noUnusedParameters`: the type check to pass.
- `npm run lint:prose` (`-- <commit>` to compare with one other than `HEAD`): fails
  when a line of prose added or changed since that commit is too long: Markdown over
  85 columns, a comment in code over 90. Rewrap the paragraph and run it again. CI
  runs it on every push.
- `npm run build`: builds the workbench into `docs/` (minified). The built files are
  not committed: on every push to `main`, `.github/workflows/deploy.yml` tests, builds
  and deploys `docs/` to GitHub Pages. On a push to `task/**` it only checks (the
  type check, and the full tiers of the tests and of the model checks).
- `npm run dev`: rebuilds on change and serves http://localhost:8765 (unminified).
- `npm run tla`: model-checks the protocol's TLA+ model in `tla/` with TLC, its local
  tier, then the traces (needs Java 17+). `npm run tla -- --full` adds the full
  tier's larger instances (a `.cfg` with the line `\* Tier: full`): leave it to CI,
  which runs each configuration in a job of its own. `npm run tla -- MCScan` checks
  one configuration of either tier. Not part of `npm test`.
- `node tools/ci.ts test <group>`: one CI job's group of test files, in the full tier.
  A new test file goes in a group of `TEST_GROUPS` in `tools/ci.ts` (its folder may
  already be one), or CI fails.

## Code and tests

- TypeScript, strict (`noUncheckedIndexedAccess`, `erasableSyntaxOnly`: no enums, no
  parameter properties). Imports end in `.ts`.
- Every file starts with a comment saying what it is and how it works. Comments explain
  why, in full sentences.
- A number's name ends with its unit: `spillBytes`, `latencyMs`.
- Push `if`s up and `for`s down: the caller decides which case applies, and the
  functions it calls do one thing, over a whole batch.
- Tests mirror `src/` in `test/`. Query results are checked against SQLite
  (`node:sqlite`); a change to execution adds its configuration to
  `test/api/sql-vs-sqlite.test.ts` and a recovery test (stop a node at many steps,
  expect the same result). Compare times with the cost model (`cpu: "model"`).
- A test must fail when what it checks breaks: remove each rule or call a change adds
  and see a test fail, on a case where the wrong behaviour can happen (a limit while
  work is running, an order when things become ready at different times); use setups
  where two kinds of id differ (2 cores per node, so a kostka split's thread differs
  from its worker; 2 executors per node for Spark), and assert that a loop over cases
  reaches every case it is meant for. A test can't pass vacuously: it asserts that
  its setup reached the case (a lookup found something, the plan has the shape the
  rule needs, a broken copy loads and passes every other check), matches words as
  whole words, asserts literal expected values rather than ones the code under test
  computed, runs every item of runnable data a change adds (each example, each
  starter), and moves a fake clock past every limit, so a broken rule fails it
  rather than hangs it. Each new public function, method and state field has a unit
  test of its branches, not only a run of the simulation. The same goes for a model's
  property, its instances and a trace that must be rejected: break the rule in a
  scratch copy and see the check fail for that reason, not another.
- A change to the protocol (`engines/kostka/protocol.ts`, the coordinator or the
  workers) changes the model in `tla/` in the same change, and `npm run tla` passes.

## Writing

The README, specs, tasks, ADRs, comments, the workbench's text and errors are read by someone
learning. Write plain, concrete English: short sentences, everyday words. Name things
as the code does (pipeline, split, output, buffer, owner). Errors say what happened
and what to do.

Docs say what the code does now. When you change a rule, grep the whole repository
(README, `tla/`, `tools/`, `src/`, comments, messages, tutorials) for the old idea in
several wordings, not only its names, and fix every hit. A claim that holds only
under a simplification of the simulation says so where it is made.
