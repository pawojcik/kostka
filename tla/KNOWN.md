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

No run is rejected now either, of nodes of 1 core or of 2 (with splits running at
once on a worker, and stops that find pieces prefetched, or not yet). Until the
coordinator gave a worker at most `QueueDepth` splits of all pipelines together,
trace validation rejected the runs where the code queued 2 splits per worker and per
pipeline and so sent a worker a third split; they were listed in `KNOWN_TRACES`
until the code kept the new limit.
