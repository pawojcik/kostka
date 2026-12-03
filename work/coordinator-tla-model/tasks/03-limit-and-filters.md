---
id: 03-limit-and-filters
status: in-progress
depends_on: [02-buffers-owners-lineage]
origin: planned
---

# 03: Limits and runtime filters

## Goal

The model covers a `Limit`'s gather that skips the producer's pending splits once it
holds enough, and scans whose runtime filter leaves out files. TLC checks it on
`MCLimit`. Serves G1 and G4.

## Context

Read the spec's **The model** (`Enough`, `EnoughRows`, runtime filters as fewer file
splits). Start from `tla/KostkaProtocol.tla` as task 02 left it and from
`coordinator.ts`: `enough`, `makeSplits` (files ruled out by a filter), and how
`recover` treats skipped splits; `OutputBuffer.enough` in `physical/buffer.ts`.

Carried over from the review of task 02 (finding 6, should fix): the second half of
`Blocked` ("an output of the partition is not available") is implied by the first (the
producer is done), because `Recover` re-runs a lost output's producer in the same step.
Add that claim as an invariant TLC checks on `MCBroadcast` and `MCShuffleJoinLive`
(for example `WholeReadsWait == \A i \in SplitIds : splits[i].status = "pending" =>
\A wi \in Pipes[splits[i].pipeline].wholeInputs :
pipeStatus[Bufs[wi.buffer].producer] = "done" => \A k \in OutputsOf(wi.buffer,
WholePart(splits[i], wi)) : outputs[k].status = "available"`), and say in the comment
on `Blocked` and in one sentence of the README that the output check is a second
guard.

## Acceptance criteria

1. `npm run tla` passes on every configuration, now with `MCLimit` (a scan into a
   `Limit`'s gather with `Enough` less than the files' tokens; 2 workers, 1 stop), with
   no violation but the known bugs in `tla/KNOWN.md`, each in under 5 minutes here.
   Checked by: running it.
2. `EnoughRows` holds, and `ExactlyOnce` applies only to queries with no `Limit`. In
   `MCLimit` a state exists where splits were skipped and then a node stopped. Checked
   by: a temporary invariant saying it never happens, and TLC reporting it violated.
3. A pipeline whose plan has a runtime filter may become ready with fewer file splits
   than files, and one without may not. Checked by: a configuration or temporary
   invariant showing both, reported in the Log.
4. `README.md`'s model section explains the `Limit` and runtime filters and
   `EnoughRows` by name. Checked by: review.
5. The type check and `npm test` pass; `npm run build` succeeds.
6. `WholeReadsWait` (or an invariant with the same meaning) is checked on
   `MCBroadcast` and `MCShuffleJoinLive` and holds; the comment on `Blocked` and the
   README say the output check is a second guard. Checked by: running it, and review.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
