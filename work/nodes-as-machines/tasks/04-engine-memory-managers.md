---
id: 04-engine-memory-managers
status: todo
depends_on: [03-cluster-built-once]
origin: planned
---

# 04: The node accounts for memory and disk; each engine decides what spills

## Goal

A node's memory and disk are **accounts**: they reserve bytes, free them, or fail
with `OutOfMemoryError` or `OutOfDiskError` when a reservation doesn't fit, and decide
nothing else. Deciding what spills and when is each engine's: kostka's worker and
Spark's executor each have a memory manager in their domain, behind a port the domain
defines, with the node's accounts underneath. After this task `src/cluster/` holds no
engine concept at all. Serves **G4** and **G1**.

## Context

- Spec: **Goals G1 and G4**, **Design → Placement and memory, in each engine** (the
  paragraph "Memory managers"), **Failures and limits** (what the errors say),
  **Alternatives** (why the spill policy leaves `cluster/`).
- Today `MemoryPool` (`src/cluster/memory.ts`) is the spill policy of both engines:
  blocks spill oldest first, a block that still doesn't fit goes straight to disk,
  state that can't spill fails. It is named in the engine's words (`"W0"`,
  `"executor 0"`) and carries the engine's advice. kostka's worker uses it through
  `NodeMemory` (`src/engines/kostka/worker/worker.ts`), Spark's executor through
  `NodeMemory` (`src/engines/spark/executor/ports.ts`) and `TaskMemory`
  (`task-memory.ts`). Its tests are `test/cluster/memory.test.ts`.
- The spill policy moves into each engine's domain (both engines' domains must not
  import `cluster/`: see `test/architecture.test.ts`). The two may start as the same
  code, but each engine owns its copy. Each manager's capacity is the runner's share
  of the node's memory; with one runner per node (until tasks 05 and 06) that is all
  of it.
- `Block.spilled` (`src/cluster/blocks.ts`) is set by the memory today; the engine's
  manager sets it on its own blocks instead, and the node's disk account is charged.
- Behaviour must not change: what spills, when, and every result stay the same.

## Acceptance criteria

1. `src/cluster/` contains no engine concept: no import from `engines/`, and none of
   the words worker, executor, slot, coordinator, driver, pipeline, stage or split
   (whole words, any case) in its code, comments or error messages. Checked by: a
   rule in `test/architecture.test.ts`, with a check that the rule sees such a word.
2. The node's memory and disk accounts reserve, free and fail with `OutOfMemoryError`
   or `OutOfDiskError` naming the node, the bytes needed and the bytes free, without
   spilling anything. Checked by: unit tests in `test/cluster/`.
3. kostka's worker memory manager spills blocks oldest first to make room, puts a
   block that still doesn't fit on disk, and fails state that doesn't fit with
   `OutOfMemoryError` ending in kostka's advice. Checked by: unit tests in
   `test/engines/kostka/` with a fake account and no cluster.
4. Spark's executor memory manager does the same for its tasks' state, its shuffle
   files (straight to disk) and its broadcasts. Checked by: unit tests in
   `test/engines/spark/` with a fake account and no cluster.
5. The existing tests of spilling, of running out of memory and of running out of
   disk, for both engines, pass with no change to what they assert. Checked by: `npm
   test`.
6. `README.md` says the node accounts for memory and disk and each engine decides
   what spills. Checked by: reading it.
7. Every query returns the same rows as before; the type check, `npm test` and
   `npm run build` pass.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
