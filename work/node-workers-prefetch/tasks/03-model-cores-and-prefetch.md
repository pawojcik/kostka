---
id: 03-model-cores-and-prefetch
status: todo
depends_on: [02-fix-limit-bug]
origin: planned
---

# 03: The model describes one worker per node with cores, 2 × cores splits, and prefetch

## Goal

`KostkaProtocol.tla` describes the new design before the code changes, and TLC checks
it on the local tier and on larger full-tier instances on CI, every property included.
Bugs TLC finds in the design are fixed in the design (and in the code, if today's code
has them too). Serves G1.

## Context

- Spec: "The model first", "The worker: one per node, a split per core", "The
  coordinator: 2 × cores splits per worker", "Prefetch" (its "Failures" bullet).
- Model: `tla/KostkaProtocol.tla` (`Workers`, `Dispatch`, `Run`, `Move`,
  `QueueDepth`, `QueuesBounded`), the `MC*` instances, `tla/mutations/`
  (`QueueTooDeep`), and the README's model section.
- What changes: one worker per node; a constant `Cores`; starting a split (while
  fewer than `Cores` run on the worker) and finishing it are separate steps, so two
  splits of one worker interleave; the limit is `2 × Cores` splits queued or running
  per worker, across pipelines; a read of a lost piece either fails or succeeds
  (prefetched before the stop), TLC choosing.
- `MCTwoPerNode` (2 workers per node) becomes an instance with 2 cores per worker.
- Instances: measure each new one with invariants only before shaping it. The local
  tier stays under 5 minutes per configuration on the Pi; the full tier is sized to
  the CI budget task 01 set (README's model section). Full-tier instances to add: 2
  cores, 2 stops, and a plan with a shuffle join and a `Limit` together; liveness on
  them too.
- Trace validation: the code still queues 2 splits per pipeline, so a run with more
  than one pipeline at once breaks the new per-worker limit. Until task 07, list the
  traces that are rejected for that reason in `KNOWN_TRACES` (with `KNOWN.md`
  saying why and which task removes them); every other trace must still be accepted.
  Run one TLC at a time on the Pi; leave the full tier to CI.

## Acceptance criteria

1. The model has one worker per node with `Cores`, at most `Cores` running splits and
   at most `2 × Cores` queued or running per worker across pipelines, and lets a read
   of a lost piece succeed or fail. Checked by: the review of `KostkaProtocol.tla` and
   the README's model section, which describes it.
2. The local tier has at least one instance with a 2-core worker; each local
   configuration passes in under 5 minutes on the Pi. Checked by: `npm run tla` timed
   on the Pi, in the Log.
3. The full tier has instances with 2 cores, with 2 stops, and with a shuffle join and
   a `Limit` in one plan; each checks every property, `Terminates` included, and
   passes within the CI budget. Checked by: the tla jobs' times on CI, in the Log.
4. A new mutation that lets a third split start on a 2-core worker fails with the
   property it names, `QueueTooDeep` fails with `QueuesBounded` under the new limit,
   and every other mutation still fails with its property. Checked by:
   `npm run tla -- --mutations`.
5. `KNOWN.md` and `KNOWN` list no bug in the model checks; `KNOWN_TRACES` lists only
   traces rejected by the per-pipeline queue (each named, with the step), and every
   other trace is accepted. Checked by: `npm run tla -- --traces` (CI), in the Log.
6. Each bug TLC found in the design, if any, is described in the Log and fixed; one
   that today's code has too is fixed in the code with a test. Checked by: the review.
7. The type check passes; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
