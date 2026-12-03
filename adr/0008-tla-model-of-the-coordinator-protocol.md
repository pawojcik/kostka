# 0008: A TLA+ model of the coordinator protocol, checked against runs of the code

- **Status:** Accepted (2026-12-03)
- **Project:** `work/coordinator-tla-model/spec.md`
- **Affects:** `tla/` (new), `tools/tla.mjs` (new), `tools/tla-traces.ts` (new),
  `src/engines/kostka/trace.ts` (new), `src/engines/kostka/sim.ts`,
  `test/engines/kostka/trace.test.ts` (new), `test/tools/tla-traces.test.ts` (new),
  `package.json`, `.github/workflows/deploy.yml`, `README.md`, `AGENTS.md`

## Context

kostka's coordinator and workers talk only by commands (`AddSplits`, `ReleaseBuffer`)
and events (`SplitDone`, `SplitFailed`, `WorkerGone`). Many rules meet in that
protocol: attempts, queues, partition owners and moves, buffers read whole, releasing
buffers, recovery from lineage, and a `Limit` skipping splits. The tests saw only the
orders of events that the deterministic simulation happens to produce, so a bug that
needs a rarer order could go unseen.

## Decision

The protocol has a model in TLA+ (`tla/KostkaProtocol.tla`), and `npm run tla`
checks it in three ways, as a check of its own (not part of `npm test`):

- **Model checking.** TLC explores every order of steps of small instances
  (`tla/MC*.tla`, `.cfg`) and checks the protocol's properties in every state:
  `ExactlyOnce`, `NoDuplicateResult`, `ReadsAvailable`, `WholeInputsComplete`,
  `ReleasedNotNeeded`, `OneOwner`, `QueuesBounded`, `EnoughRows` and `Terminates`.
- **Mutations.** `tla/mutations/` breaks one rule at a time; `npm run tla --
  --mutations` passes only when each broken model fails with the property it is for.
- **Trace validation.** `exportTrace` (`src/engines/kostka/trace.ts`) turns a run of the
  simulation into the model's terms; `tools/tla-traces.ts` writes it as a TLA+ module,
  and TLC checks (`tla/KostkaTrace.tla`) that the run is a behaviour of the model.

A bug the check finds in the code is recorded, not fixed in the same project:
`tla/KNOWN.md` says what happens step by step, and `KNOWN` in `tools/tla.mjs` lists the
property and configuration, so `npm run tla` passes while the bug is exactly that one.

## Design

```mermaid
flowchart LR
  M[KostkaProtocol.tla] --> MC[MC* instances<br/>every order of steps]
  M --> MU[mutations/<br/>one rule broken each]
  M --> KT[KostkaTrace.tla]
  S[sim.ts run] --> X[exportTrace] --> W[tools/tla-traces.ts<br/>Trace module] --> KT
  MC & MU & KT --> TLC[TLC via tools/tla.mjs]
  TLC --> K{violation?}
  K -->|listed in KNOWN| P[pass, print the known bug]
  K -->|other| F[fail]
```

- **The model** has no rows: splits, outputs (by partition), buffers, owners, attempts,
  queues, a lost-message inbox, and node stops. Names follow `coordinator/state.ts`.
  `Recover` reaches a fixpoint through released buffers, as `Coordinator.recover`
  does. Workers keep hash tables of build sides they read (`cache`), and the
  coordinator may act between one node's `WorkerGone` events (`MidStop`), as the code
  does.
- **Instances** are sized to finish in under 5 minutes each on a Raspberry Pi (about
  25-35k states a minute for safety, about 6k with liveness). `Terminates` is checked
  on instances made for it (`MCShuffleJoinLive`, `MCLimitLive`, and the scans and
  broadcast); the larger ones check safety only. `MCTwoPerNode` uses symmetry.
- **Traces** come from the recovery test's queries with 2 workers per node, with and
  without stopped nodes, plus a query whose runtime filter skips files. The trace
  module replaces the model's free choices (`Outs`, `OwnerChoices`) with the code's.
  TLC prints the step it took for each record. A trace is rejected at the step after
  the last one taken, and a second run prints the model's state there. Two edited
  traces in `tla/bad-traces/` must be rejected at a stated record. Each is refused
  only by the rule it is for, which was shown by removing that rule.
- **Java and TLC** are not npm dependencies: `tools/tla.mjs` needs Java 17+ and
  downloads a pinned `tla2tools.jar`, checked by SHA-256, into `.cache/tla/`. CI's
  `tla` job runs the model checks, the mutations and the traces, and blocks the deploy.
- `AGENTS.md`: a change to the protocol, the coordinator or the workers changes the
  model in the same change, and `npm run tla` passes.

## Consequences

- The check found one bug in the code (`tla/KNOWN.md`). `Coordinator.enough` skips a
  split that `recover` put back to pending, so a `Limit` query can get stuck after a
  stop. Until it is fixed, `MCLimit` stops at it and hides any later violation there.
- Every protocol change now costs a model change and a TLC run (about 15 minutes for
  everything on the Pi, under a minute per configuration on CI).
- The instances are small: a bug that needs more workers, files or stops than they
  have is not seen. Trace validation covers larger runs, but only their one order of
  steps.
- Some mutations copy a step of the model; when that step changes, its copies must
  change too (README, "Mutations").

## Alternatives considered

- **A model with no trace validation:** it would drift from the code unseen.
- **TLAPS proofs, Apalache:** more effort, or a larger tool, for a model that keeps
  changing; TLC is the one a learner meets in tutorials.
- **Traces as JSON with the Community Modules:** one more jar; a TLA+ module needs none.
- **TLC in `npm test`:** every test run would need Java and minutes more.
