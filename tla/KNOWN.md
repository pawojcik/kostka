# Known bugs

The bugs TLC found in kostka's coordinator protocol that are not fixed yet. The model
in `KostkaProtocol.tla` follows the code as it is, so when TLC finds that the code's
protocol breaks a property, the bug is recorded here, and listed in `KNOWN` in
`tools/tla.mjs` (the property and the configuration), instead of being fixed in the
same change. `npm run tla` then passes and prints the known bug, as long as TLC
reports exactly that violation, and fails when the violation is gone or another
property breaks.

A run of the code that trace validation rejects because of a bug in the code (not a
gap in the model), or because the model describes a design the code does not follow
yet, is recorded the same way, by its query, stop and the record it is rejected at,
and listed in `KNOWN_TRACES` in `tools/tla.mjs`. Such a run passes only while the
model rejects it at that record.

Each entry says:

- the property violated, and the configuration (`MC*.cfg`) that shows it;
- the counterexample in plain words, step by step, and which steps of the simulation
  would produce it (so it is a behaviour the code can take, not a mistake of the
  model);
- the code it concerns.

A fix removes its entry here and in `tools/tla.mjs`, and adds a mutation in
`mutations/` that brings the bug back, so that a check shows it stays fixed.

There is none now. The last one was fixed in `Coordinator.enough`: a Limit's gather
that holds enough skipped every pending split of its producer, also one that
`recover` had put back to make a lost output a reader still needed, so the reader
was blocked forever. Now it skips only the pending splits never sent (attempt 0).
The mutation `SkipSentBefore` brings the old rule back, and `MCLimit` catches it
with `ReleasedNotNeeded`.

## Runs rejected until the code follows the model

The model describes the design of the `node-workers-prefetch` project ahead of the
code: the coordinator gives a worker at most `QueueDepth` splits not done, of all
pipelines together. The code still queues up to 2 splits per worker **and per
pipeline** (`queueDepth: 2` in `sim.ts`, counted by `Coordinator.fill` per
pipeline). So when two pipelines run at once, the code sends a worker a third split
that the model, with `QueueDepth` 2 and `Cores` 1 (the trace queries run on nodes of
1 core, so their worker runs one split at a time), refuses: `Dispatch` finds no room.

That happens in every run with a stop whose recovery sends a split again (attempt 2)
to a worker that already has 2 splits of other pipelines queued: 24 runs of
`shuffle_join`, 13 of `broadcast_limit` and 1 of `count`. Each is in `KNOWN_TRACES`
with the record of its history that the model rejects, an `AddSplits ... runs again`;
at that record the model has the split pending and not blocked, its worker up, and 2
splits queued on the worker. Every other run, and both bad traces (now on runs of
`count`, which the model accepts up to the records they put in), is checked as
before.

Task 05 makes the coordinator count every pipeline's splits, and task 07 removes
these entries (and runs the traces with 2 cores per node).
