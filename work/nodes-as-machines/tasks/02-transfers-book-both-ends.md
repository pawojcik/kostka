---
id: 02-transfers-book-both-ends
status: todo
depends_on: [01-node-resources-and-threads]
origin: planned
---

# 02: A transfer between two nodes books both ends

## Goal

When a unit on node A reads a block held by node B, the transfer books A's network
in and B's network out over the same interval: it starts at the earliest time, from
the unit's cursor on, when both are free for as long as it takes. A node serving its
blocks to many readers makes them take turns on its network out. Serves **G3**.

## Context

- Spec: **Design → The cluster and its nodes**, the paragraphs "A transfer between
  two nodes books both ends" (with its sequence diagram) and "Forgetting old
  bookings".
- Today (after task 01) a block read from another node books only the reader's
  network in. The blocks are read through `DataPlane` (`src/cluster/blocks.ts`);
  kostka reads pieces in `src/engines/kostka/unit-context.ts`, Spark reads shuffle
  files through `readBlock` in `src/engines/spark/sim.ts`. The unit needs to know
  which node holds the block, which the data plane already does.
- Bookings that end before a floor are forgotten. The floor becomes the event loop's
  current time, the same for every node (`src/cluster/loop.ts`), not the node's own
  earliest clock: a reader on A may book B's network out before B's clocks.
- Messages to the scheduler (coordinator, driver) and table reads book only the
  node's end: they are not machines (spec, Non-goals).
- The sender counts the bytes in its `network_out`.

## Acceptance criteria

1. A read of a block on node B from a unit on node A books A's network in and B's
   network out over the same interval: two units on different nodes that read from B
   at the same time take turns (the second has a `wait:network` segment), while B's
   own network reads at that time don't wait. Checked by: a unit test in
   `test/cluster/`, with no engine.
2. A booking on B made from A at a time before every one of B's thread clocks never
   overlaps an earlier booking of B's network out. Checked by: a unit test in
   `test/cluster/` that books B's out from B, advances B's clocks past it, then books
   from A at an earlier time.
3. After a query on 2 nodes with a shuffle (each engine), the sum of all nodes'
   `network_out` bytes equals the sum of the bytes they read from each other.
   Checked by: a test in `test/execution/` for each engine.
4. Stopping a node while another node is reading from it still recovers: the
   existing recovery tests of both engines pass unchanged. Checked by: `npm test`.
5. `README.md`'s cluster section says a transfer books both ends. Checked by: reading
   it.
6. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
