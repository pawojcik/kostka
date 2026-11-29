---
id: 07-node-metrics
status: in-progress
depends_on: [02-transfers-book-both-ends, 04-engine-memory-managers]
origin: planned
---

# 07: Every node records its metrics over time

## Goal

Each node records every piece of work it books (resource, start, end, bytes, the step
it was booked in) and every change of its memory and disk accounts. `Node.metrics(at,
buckets)` returns, exactly as of step `at`, its CPU (busy cores of all cores), network
in and out and disk read and write (bytes per second), and memory and disk used, cut
into equal spans from 0 to the elapsed time. Every execution's state carries them for
every node, with 120 buckets. Serves **G5**.

## Context

- Spec: **Design → Metrics**, and **Failures and limits** (a query with no units).
- The bookings are made in `src/cluster/` (tasks 01 and 02), and the accounts are
  the node's (task 04). The step a booking belongs to is the step being recorded by
  the `History` (`src/cluster/loop.ts`) when it is made.
- A piece of work spreads its bytes evenly over its time. A span's memory and disk
  values are the highest in it.
- The state is built by each engine's `state(at)` from the history's frames: the
  metrics are added to each node's frame there, the same way for both engines (and
  the toy engine), with no engine computing them itself.
- The state is sent to the workbench for every step shown, so keep it small: 120
  buckets of 7 numbers per node.

## Acceptance criteria

1. For any execution and step, each node's series are exact: the CPU series times
   `cores` times the bucket length sums to the node's CPU time booked up to that
   step; the network-in series times the bucket length sums to its network-in bytes
   (the same for out, disk read and write); the memory series' highest value is the
   peak used up to that step. Checked by: a unit test in `test/cluster/`, and a test
   of both engines in `test/execution/`.
2. Work booked after step `at` doesn't show in the series of step `at`. Checked by: a
   unit test in `test/cluster/`.
3. Under `cpu: "model"`, two runs of the same query give the same metrics at every
   step. Checked by: a test in `test/execution/`.
4. A query on an empty table gives every node series of zeros. Checked by: a test in
   `test/execution/`.
5. `README.md`'s cluster section describes the metrics. Checked by: reading it.
6. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
