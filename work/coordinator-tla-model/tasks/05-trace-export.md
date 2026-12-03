---
id: 05-trace-export
status: in-progress
depends_on: [03-limit-and-filters]
origin: planned
---

# 05: Exporting the trace of a run

## Goal

`exportTrace(execution)` in `src/engines/kostka/trace.ts` returns the trace of a
kostka run, in the model's terms: the plan's shape, the file tokens, and one record
per step of the history with the commands and events as values. Serves G2.

## Context

Read the spec's **Trace validation** and **Compatibility**. Start from
`src/engines/kostka/sim.ts` (`log`, `drain`, `decided`, `stopNode`, the history),
`src/cluster/loop.ts` (`LoggedMessage`, `Step`, `History`),
`src/engines/kostka/protocol.ts`, and `coordinator/state.ts` (split and owner
histories by `seq`). Match the constants and record fields to `tla/KostkaProtocol.tla`
as task 03 left it: the next task reads this trace in TLA+.

`sim.ts` keeps each step's commands and events (lost events included) as values, by
reference, beside the text it keeps now. `trace.ts` is a pure function over the
execution: the coordinator and the workers do not change.

Carried over from the review of task 04 (should fix and a note): in `README.md`'s
paragraph "A mutation is two files", say that when a step of `KostkaProtocol.tla`
changes, the mutations' copies of that step (`Dispatch`, `HandleGone`, `AcceptDone`,
`StopNode`, `Receive`, `SkipForEnough`) change the same way, or a copy drifts and still
passes `--mutations`. In the header of `tla/mutations/OldAttempt.tla`, say that the code
checks only `Current` (`coordinator.ts`, `splitDone`), and that the model's extra
"worker up" check drops the same late events, so both guards are removed.

## Acceptance criteria

1. For the shuffle join of the recovery test (`select name, sum(v), count(*) from f join
   d on f.k = d.k group by name`, joinStrategy shuffle, shufflePartitions 4), run with
   2 workers per node on 2 nodes and node 1 stopped after 10 steps, `exportTrace` returns
   one record per step of the history in order, with the plan's pipelines, buffers,
   workers and their nodes; every `AddSplits`, `ReleaseBuffer`, `SplitDone`,
   `SplitFailed` and `WorkerGone` of the history as a value (no rows, metrics or piece
   sizes); the lost events; and the splits made at each `plan` step with what each
   reads. Checked by: `test/engines/kostka/trace.test.ts`, which compares the records'
   messages with the history's messages one to one and asserts every kind above
   appears.
2. Worker and node ids are kept apart: in the test above, a record names worker 3 on
   node 1. Checked by: the same test.
3. A query with a runtime filter that skips files has fewer file tokens than the
   scanned table has files, and the skipped files are named. Checked by: the same test
   file, on the runtime filter query of `test/engines/kostka/execution.test.ts`.
4. `exportTrace` returns plain data: `JSON.stringify` of it, parsed back, is deep
   equal to it. Checked by: the same test file.
5. The golden fixture test and the recovery tests pass unchanged. Checked by:
   `npm test`.
6. The type check and `npm test` pass; `npm run build` succeeds.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
