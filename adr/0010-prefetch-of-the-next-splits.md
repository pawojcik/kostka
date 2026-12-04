# 0010: A worker prefetches the input of its queued splits

- **Status:** Accepted (2026-12-04)
- **Project:** `work/node-workers-prefetch/spec.md`
- **Affects:** `src/engines/kostka/worker/worker.ts`,
  `src/engines/kostka/worker/memory.ts`, `src/engines/kostka/sim.ts`,
  `src/engines/kostka/trace.ts`, `tla/KostkaProtocol.tla`, `tla/KostkaTrace.tla`,
  `tools/tla.mjs`, `src/ui/app/engines/kostka/workers.tsx`, `README.md`

## Context

A queued split held no data: the worker read its file or pieces only when the split
started, so a core waited for that IO every time, even while the node's disk and
network had nothing to do.

## Decision

While its splits run, a worker reads ahead the input of the splits it has queued,
oldest first, one split at a time: a data file's bytes, and the pieces it reads that
are on other nodes (a build side's only while its hash table is not cached). Each
part is a block its memory manager holds with the kind `prefetch`: in memory if
there is room, else on the node's disk, else not kept. A prefetch never fails the
query.

A split that starts reads what was prefetched (from disk if it spilled, waiting for
it if it is still being read) and reads the rest itself. A prefetched copy of a
piece stays usable when the piece's node stops after it was read.

## Design

```mermaid
flowchart TD
  P[prefetch a block] --> F{fits in memory?}
  F -- yes --> M[held in memory]
  F -- no --> D{fits on disk?}
  D -- yes --> S[on disk]
  D -- no --> X[not kept]
  M -- "a running split needs memory" --> S
  S -- "the disk is needed" --> X
```

- **Memory manager** (memory.ts): a prefetched block is the least urgent thing it
  holds. When something new doesn't fit, it spills prefetched blocks first, then
  pieces; on a full disk it drops prefetched blocks only when that makes the new
  piece fit. A split's prefetched blocks are freed when it ends or fails.
- **Worker** (worker.ts): `nextPrefetch` and `prefetch` choose and read; `copiesOf`
  says which copies of a lost piece it still holds.
- **Infrastructure** (sim.ts): a prefetch runs on its node's prefetch thread, a lane
  of its own after the cores, with the usual IO segment kinds and a `wait:prefetch`
  wait. It makes no step.
- **Model:** `Prefetchable(n)` is what other workers' queued splits may have
  prefetched from node `n` before it stops. Trace validation replaces it with what
  the code's prefetch held (`TracePrefetchChoices`), and checks runs on 2 cores with
  stops that find pieces prefetched, and not yet.

## Consequences

- A split's IO overlaps the splits running before it: CPU waits less.
- Simulated times changed: the golden fixture was recorded again (148 of 162 cases
  equal with the numbers masked).
- Each node has one more thread: tests that count threads or pick units by position
  select by kind instead.
- With IO cost on, a prefetch often ends after the next stop, so the trace that
  shows a stop finding a usable copy runs with `io: "none"`.
- State (hash tables, aggregates, sorts) still can't spill; prefetch doesn't change
  that.

## Alternatives considered

- **A `prefetch` segment on the split's lane:** the read happens on another thread;
  its own lane shows where it runs and that it overlaps the cores.
- **Prefetch every queued split at once:** more memory and disk for input that may
  never run (a `Limit`, a stop); one split at a time, oldest first, is enough to keep
  the cores fed.
