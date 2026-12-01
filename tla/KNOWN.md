# Known bugs

The bugs TLC found in kostka's coordinator protocol that are not fixed yet. The model
in `KostkaProtocol.tla` follows the code as it is, so when TLC finds that the code's
protocol breaks a property, the bug is recorded here, and listed in `KNOWN` in
`tools/tla.mjs` (the property and the configuration), instead of being fixed in the
same change. `npm run tla` then passes and prints the known bug, as long as TLC
reports exactly that violation, and fails when the violation is gone or another
property breaks.

Each entry says:

- the property violated, and the configuration (`MC*.cfg`) that shows it;
- the counterexample in plain words, step by step, and which steps of the simulation
  would produce it (so it is a behaviour the code can take, not a mistake of the
  model);
- the code it concerns.

A fix removes its entry here and in `tools/tla.mjs`.

## None so far

TLC finds no violation in the configurations there are.
