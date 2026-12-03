---
id: 06-trace-validation
status: in-progress
depends_on: [05-trace-export]
origin: planned
---

# 06: Checking traces against the model

## Goal

`npm run tla -- --traces` runs real queries, exports their traces, and has TLC check
that each is a behaviour of the model; a trace the model does not allow fails at the
record no step matches. `npm run tla` runs it after the configurations. Serves G2
and G4.

## Context

Read the spec's **Trace validation** and **Running it**. Start from
`src/engines/kostka/trace.ts` (task 05), `tla/KostkaProtocol.tla` and `tools/tla.mjs`.
The runner writes each trace as a TLA+ module (`.cache/tla/traces/Trace_N.tla`: the
plan as constants and a sequence of records); `tla/KostkaTrace.tla` defines a
behaviour that takes one model action per record, with the record's choices. Use
TLC's usual approach to trace validation (a variable for the position in the trace,
an action per kind of record that conjoins the model's action with the record's
values, and an invariant or property that the whole trace is consumed, so TLC
reports the last record it reached when it is not).

Traces: the 3 queries of the recovery test in `test/engines/kostka/execution.test.ts`,
with 2 workers per node, each with no stop and with a node stopped every 3 steps; and
the runtime filter query.

From task 05 (its Log has the details):
- A stopped node's second `WorkerGone` is not in the step right after the first: the
  coordinator's decisions on the first come between, and they can assign splits to the
  second worker, which is still up in its view. The model's urgent handling of
  `WorkerGone` must allow steps in between, or the trace won't match.
- In the code a file's rows go to several shuffle partitions, and `makeSplits` drops
  outputs with no rows; the model's `Part[t]` sends each token to one partition.
- Carried over from review 2 of task 05 (should fix): rewrap the bullet at the top of
  `src/engines/kostka/trace.ts` (lines 15-19; line 18 is 99 characters).

## Acceptance criteria

1. Every trace above is accepted, or rejected only as a known bug in `tla/KNOWN.md`
   (named by query and stop). The run prints how many traces it checked and the time.
   Checked by: `npm run tla -- --traces`.
2. The runner checks that it checked what it should: a trace with a stopped node exists
   for each of the 3 queries, and at least one has a split at attempt 2. Checked by:
   the runner fails when they don't, shown by running it with the stops turned off.
3. Two traces the model does not allow are rejected, each naming its record and that
   record's text from the history: the shuffle join's trace edited so that a split is
   dispatched while an output it reads is lost, and one where a `SplitDone` of an old
   attempt is accepted. Checked by: fixtures in `tla/bad-traces/`, run by
   `npm run tla -- --traces`, which passes only when each fails at its stated record.
4. `README.md`'s model section explains trace validation, how to read a failure
   (find the record in the workbench's history and the action the model expected), and
   every property in `KostkaProtocol.tla` is named in it. Checked by: review, and a
   grep of each property's name in `README.md`.
5. The type check and `npm test` pass; `npm run build` succeeds.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
