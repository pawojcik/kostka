---
id: 01-ci-matrix-and-tla-tiers
status: todo
depends_on: []
origin: planned
---

# 01: CI runs the tests and the model checks as parallel jobs, with a full tla tier

## Goal

CI gives a task branch its answer sooner and can check larger TLA+ instances: the full
test tier and the model checks run as parallel matrix jobs, `npm run tla` has a local
and a full tier, and TLC's speed and memory on a GitHub runner are measured, so later
tasks can size instances for CI. Serves G1 (the CI budget) and exit criterion 17.

## Context

- Spec: "Where the checks run", and "The model first" (the bullet on larger instances
  and tiers).
- `.github/workflows/deploy.yml`: today one `test` job (type check and
  `npm run test:full`) and one `tla` job (`npm run tla`, which runs every
  configuration and then the traces, and `npm run tla -- --mutations`). `build` needs
  both.
- `tools/tla.mjs`: `main()` runs every `tla/MC*.cfg`, then `checkTraces()`;
  `KNOWN`, `KNOWN_TRACES`. `tools/test.mjs` and `test/helpers/tier.ts`: the test
  tiers.
- How to split the tests: by groups of test files of similar run time (measure the
  times on CI from one run's log first, then group). How to split the model checks:
  one job per configuration, or a few small ones together; the traces and the
  mutations in jobs of their own. A matrix job that names a configuration runs
  `npm run tla -- <name>`.
- The full tla tier: a way to mark a configuration as full-tier only (a name prefix,
  a list in `tools/tla.mjs`, or a comment in its `.cfg`; pick one and document it).
  This task adds no new instance: it only makes the tier exist and empty.
- Measuring: run each existing configuration on a GitHub runner (one CI run of the
  matrix) and record TLC's distinct states per minute, with and without a liveness
  property, and its peak memory (TLC's `-Xmx` default, or what it reports). From
  that, set the budget for the slowest full-tier configuration (a number of minutes,
  with its reasoning) in `README.md`'s model section and in this task's Log.

## Acceptance criteria

1. CI runs the full test tier as at least 3 parallel jobs, and together they run
   every test file exactly once. Checked by: a CI run's jobs, and a check in the
   workflow (or a script it runs) that fails when a test file is in no group or in
   two.
2. CI runs the model checks as parallel jobs: one per configuration (or small ones
   grouped), the traces in their own, the mutations in their own; together they run
   every configuration of the local and full tiers. Checked by: a CI run's jobs, and
   a check that fails when a `tla/MC*.cfg` is in no job.
3. `build` (and so `deploy`) needs every test and tla job. Checked by:
   `deploy.yml`.
4. `npm run tla` runs the local tier and the traces as today; `npm run tla -- --full`
   runs the local and full tiers and the traces; `npm run tla -- <name>` runs one
   configuration of either tier. Checked by: running each on the Pi (with the full
   tier empty, `--full` runs what `npm run tla` runs), in the Log.
5. TLC's states per minute (safety and with liveness) and peak memory on a GitHub
   runner, and the CI budget for one full-tier configuration, are written in
   `README.md`'s model section. Checked by: the numbers come from a CI run whose id
   is in the Log.
6. `README.md` (Tests, and the model section) and `AGENTS.md` (Commands, Workflow)
   say what runs where: the local tiers on the Pi while working, the full tiers on CI.
7. The type check passes; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
