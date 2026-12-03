# Known bugs

The bugs TLC found in kostka's coordinator protocol that are not fixed yet. The model
in `KostkaProtocol.tla` follows the code as it is, so when TLC finds that the code's
protocol breaks a property, the bug is recorded here, and listed in `KNOWN` in
`tools/tla.mjs` (the property and the configuration), instead of being fixed in the
same change. `npm run tla` then passes and prints the known bug, as long as TLC
reports exactly that violation, and fails when the violation is gone or another
property breaks.

A run of the code that trace validation rejects because of a bug in the code (not a
gap in the model) is recorded the same way, by its query and stop, and listed in
`KNOWN_TRACES` in `tools/tla.mjs`. There is none so far: every trace
`npm run tla -- --traces` checks is accepted.

Each entry says:

- the property violated, and the configuration (`MC*.cfg`) that shows it;
- the counterexample in plain words, step by step, and which steps of the simulation
  would produce it (so it is a behaviour the code can take, not a mistake of the
  model);
- the code it concerns.

A fix removes its entry here and in `tools/tla.mjs`.

## A Limit skips a split that runs again, and its reader is blocked forever

- **Property:** `ReleasedNotNeeded`, in `MCLimit` (a scan of 3 files into a Limit's
  gather with `Enough` 2, then the result pipeline reading it whole; 2 workers, 1
  stop). The query then never ends, so `Terminates` would fail too, and TLC would
  report a deadlock. `MCLimitSafety` checks the other safety properties on the same
  plan, with the deadlock check off; it is removed when this is fixed. While the bug
  stands, `MCLimit` stops at its first `ReleasedNotNeeded` violation, so any other
  way to break `ReleasedNotNeeded` (or `Terminates`) after a stop is hidden behind
  it: whoever fixes it should expect other violations to show up.
- **What happens** (TLC's counterexample, 13 states):
  1. P0 is ready with splits 1, 2 and 3 (files f1, f2, f3). Splits 1 and 2 go to
     W0, split 3 to W1.
  2. W0 runs split 1 and W1 runs split 3; the coordinator takes both `SplitDone`s.
     The gather holds 2 tokens, but no split of P0 is pending, so nothing is skipped.
  3. W0 runs split 2; its `SplitDone` is on its way.
  4. W1's node stops. Split 3's output is lost, and P1 (not started) still needs it,
     so `recover` puts split 3 back to pending, to run again.
  5. The coordinator takes split 2's `SplitDone`. The gather's available outputs
     hold 2 tokens (f1, f2), enough for the Limit, so `enough` skips P0's pending
     splits: split 3, the one running again. P0 is done.

  Split 3's output is lost and still needed, but its split is skipped, not done, so
  nothing makes it again: `recover` runs again only done splits. P1 is then ready,
  and its split reads every output of the gather, the lost one too; it is blocked
  forever. In the simulation: the same steps with a node stopped between the
  `SplitDone`s, and the run ends with "the query is stuck: nothing can happen"
  (`sim.ts`).
- **The code:** `Coordinator.enough` skips every pending split, also one that
  `recover` put back to pending; `Coordinator.makeSplits` puts outputs that are not
  available into a reader's splits; `Coordinator.recover` runs only done splits.
  (`src/engines/kostka/coordinator/coordinator.ts`.) A fix could skip only splits
  that never ran (attempt 0), or leave out of a reader's splits the outputs of
  skipped splits.
