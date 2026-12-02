---
id: 02-buffers-owners-lineage
status: in-progress
depends_on: [01-runner-and-scan-model]
origin: planned
---

# 02: Shuffles, build sides, partition owners and lineage

## Goal

The model covers queries with shuffles and joins: buffer splits cut from outputs,
buffers read whole (build sides, per partition or all), partition owners and moves,
releasing buffers, and recovery from lineage through several pipelines, back to the
scans. TLC checks it on `MCShuffleJoin`, `MCBroadcast` and `MCTwoPerNode`. Serves G1
and G4.

## Context

Read the spec's **The model** (tokens, steps, properties, instances) and
**Bugs the check finds**. Start from `tla/KostkaProtocol.tla` as task 01 left it and
from `coordinator.ts`: `makeSplits`, `assignOwners`, `blocked`, `eligible`, `fill`,
`move`, `inputsOf`, `workerGone` (moving partitions), `needed`, `recover`, `release`;
`physical/buffer.ts` for modes, outputs and partitionings; the README's **Recovery**.

Add: buffer sources and the free cut of outputs into splits (`Ready`); `WholeInputs`;
`owners` and `Move`; partitions moving when a worker is gone; `Run` failing with
`lost` when a piece it reads is gone; `Recover` to a fixpoint, including released
outputs needed again; `Part` for shuffles. Properties: `ReadsAvailable`,
`WholeInputsComplete`, `ReleasedNotNeeded`, `OneOwner`, and `ExactlyOnce` extended to
the stream path through buffers.

## Acceptance criteria

1. `npm run tla` passes on `MCScan`, `MCShuffleJoin` (build and probe scans shuffled
   into 2 partitions sharing a partitioning, a join reading the build whole per
   partition, a gather; 2 workers on 2 nodes, 1 stop), `MCBroadcast` (a broadcast build
   read whole by every probe split; 2 workers, 1 stop) and `MCTwoPerNode`
   (`MCShuffleJoin` with 2 workers on each of 2 nodes), with no violation but the known
   bugs in `tla/KNOWN.md`, each in under 5 minutes here. Checked by: running it.
2. Each new step and property is reached: in `MCShuffleJoin`, states exist where a
   partition moved, where a split failed with `lost`, where a done pipeline is running
   again, and where a released output was needed again; in `MCTwoPerNode`, where one
   stop made two `WorkerGone`. Checked by: a temporary invariant per case that says it
   never happens, and TLC reporting each violated.
3. Every known bug added to `tla/KNOWN.md` names the property, the configuration, the
   counterexample in plain words step by step, the code it concerns, and why the code
   can take that behaviour; and it is listed in `tools/tla.mjs`. Checked by: review.
4. `README.md`'s model section explains the new state, steps and each new property by
   name, with what bug it would catch. Checked by: review.
5. The type check and `npm test` pass; `npm run build` succeeds.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
