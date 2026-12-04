---
id: 07-trace-validation-cores
status: todo
depends_on: [03-model-cores-and-prefetch, 06-prefetch]
origin: planned
---

# 07: Trace validation checks runs with cores and prefetch against the model

## Goal

`exportTrace` and `KostkaTrace.tla` carry cores, concurrent splits on one worker and
prefetched reads, and TLC accepts every trace of runs on nodes with 2 cores, with and
without stopped nodes. `KNOWN_TRACES` is empty. Serves G1 and G4.

## Context

- Spec: "The model first", "Prefetch" ("Failures"), exit criteria 12 and 13.
- Code: `src/engines/kostka/trace.ts` (`exportTrace`, `queueDepth`),
  `tools/tla-traces.ts`, `tla/KostkaTrace.tla`, `TRACE_QUERIES` and `KNOWN_TRACES` in
  `tools/tla.mjs`, `tla/bad-traces/`, `test/engines/kostka/trace.test.ts`,
  `test/tools/tla-traces.test.ts`.
- The trace must tell the model which reads of a lost piece succeeded (prefetched)
  and which failed, as it already replaces other free choices with the code's.
  `tla/KostkaTrace.tla` still has `TracePrefetchable(n) == {}` after task 06: a trace
  in which a split finishes from a prefetched copy after its piece's node stopped
  would be rejected (review of 06, note 5). Fill it from the trace.
- Add trace runs with 2 cores per node, including a stop where a prefetched piece's
  node goes and one where a piece is lost before it was prefetched.
- Include a trace of a `Limit` query with a stop, so the rule fixed in task 02 (a
  `Limit` skips only splits never sent) is checked against the model from a run of
  the code (none covered it; review of 02).
- A trace rejected for a bug in the code: fix it (in the code, and the model if the
  model is wrong too), with a test; say in the Log what it was.

## Acceptance criteria

1. `npm run tla -- --traces` accepts every trace, with runs on 2 nodes with 2 cores
   each, with and without stops, and `KNOWN_TRACES` is empty. Checked by: CI's
   traces job.
2. Among the traces, one has a split that finishes with a piece prefetched before its
   node stopped, and one has a split that fails with a piece lost before it was
   prefetched. Checked by: a test in `test/engines/kostka/trace.test.ts` that finds
   both.
3. A new bad trace where a third split starts on a 2-core worker is rejected at the
   stated record, and only by the rule it is for (shown by removing that rule in a
   scratch copy, in the Log). Checked by: `tla/bad-traces/` and
   `npm run tla -- --traces`.
4. `README.md`'s trace validation section and `KNOWN.md` describe it as it is.
5. The type check and `npm test` pass; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
