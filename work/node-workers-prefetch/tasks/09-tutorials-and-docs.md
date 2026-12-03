---
id: 09-tutorials-and-docs
status: todo
depends_on: [04-one-worker-per-node, 05-queue-limit-per-worker, 06-prefetch, 07-trace-validation-cores, 08-nodes-charts]
origin: planned
---

# 09: Every tutorial, the README and AGENTS.md describe kostka as it is now

## Goal

Every tutorial was walked through to its end in the browser, and nothing in a
tutorial, the README or `AGENTS.md` is stale: not this project's changes (one worker
per node, a split per core, 2 × cores splits, prefetch, the Nodes charts, the model's
tiers), and not anything older found on the way. Serves G6.

## Context

- Spec: "Workbench and docs", exit criterion 15.
- `src/ui/app/tutorial.tsx`: every tutorial (today "Your first query", "How the work
  is split", "A worker fails", "What the optimizer saves you", "Spark-style: stages,
  shuffles and slots", "Skew: one partition with most of the rows", and any other),
  each step's text and its target.
- Walk each one in headless Chromium (load data on the Tables tab first), step by
  step, reading what the step says against what the workbench shows; list in the Log
  every stale sentence found and its fix, and each tutorial walked with its last
  step reached.
- Earlier tasks updated the README sections they changed; this task reads the whole
  README's kostka, model, Nodes and Tests sections for what they missed.

## Acceptance criteria

1. Each tutorial was walked to its last step in headless Chromium after loading data,
   every step's target was found, and the Log lists each stale sentence and its fix.
   Checked by: the Log, and the review re-walking at least two tutorials.
2. `grep -rn "workersPerNode\|k = 2\|per pipeline\|runners per node" README.md src/ui
   AGENTS.md` finds nothing stale (any hit is explained in the Log). Checked by: the
   grep.
3. A tutorial whose text says how many workers a node has, how splits are queued, or
   what the Nodes charts show, says what the workbench shows. Checked by: the review.
4. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the last
   commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
