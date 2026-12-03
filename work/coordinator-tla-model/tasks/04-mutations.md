---
id: 04-mutations
status: in-progress
depends_on: [03-limit-and-filters]
origin: planned
---

# 04: Each property catches the bug it is for

## Goal

For each safety property and `Terminates`, a copy of the model with one rule broken
makes TLC report that property, and `npm run tla -- --mutations` checks all of them.
Serves G1.

## Context

Read the spec's exit criterion 2. Start from `tla/KostkaProtocol.tla` and
`tools/tla.mjs`. A mutation is a small change to one action; keep each as a module in
`tla/mutations/` that differs from the model only in that action (for example by
`INSTANCE` of the model with one definition overridden, or a copy with a header
comment saying what is broken and which lines differ), so a reader sees the
difference at once.

## Acceptance criteria

1. `tla/mutations/` has one broken model per rule, each with a configuration and the
   property it must break: accept a `SplitDone` from an old attempt
   (`NoDuplicateResult` or `ReadsAvailable`); dispatch a blocked split
   (`ReadsAvailable`); release a buffer while a reader runs (`ReleasedNotNeeded`); skip
   `Recover` (`Terminates`); let a worker queue `QueueDepth + 1` (`QueuesBounded`);
   never move a gone worker's partitions (`OneOwner`); and one for each other property
   in the spec's **Properties** (`ExactlyOnce`, `EnoughRows`, `WholeInputsComplete`).
   Checked by: the folder, reviewed against the list.
2. `npm run tla -- --mutations` passes only when every mutation fails with its
   expected property; it fails, naming the mutation, if one passes or breaks another
   property. Checked by: running it, and running it with one mutation's broken rule
   made correct again.
3. `README.md`'s model section says what the mutations are for and how to add one.
   Checked by: review.
4. The type check and `npm test` pass; `npm run build` succeeds.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
