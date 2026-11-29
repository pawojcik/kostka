---
id: 09-stopped-node-metrics
status: in-progress
depends_on: [07-node-metrics, 08-nodes-tab]
origin: "adhoc: 08's review found a stopped node still shows disk used, and its charts go on past the time it was stopped"
---

# 09: A stopped node does nothing more, in its frame and its metrics

## Goal

When `stopNode(n)` stops node *n* at time *t*, the node does nothing after *t*: its
memory and disk used drop to 0 at *t*, as the spec's **Failures and limits** says
("every block in its memory or on its disk is gone"), and no CPU, network or disk
work shows in its metrics after *t*. The Nodes tab's card and charts for a gone node
then show what the tutorial says: "Node 1 is gone … it will do nothing more". Serves
**G5** (metrics exactly as the units used them) and **G6**.

## Context

- Spec: **Design → Failures and limits** and **Design → Metrics**.
- Found by the review of task 08 (round 1, note 3): a gone node's card still shows
  disk used (for example 478 B), and the implementor of 08 saw a stopped node's charts
  go on past the stop. Units are booked ahead of the loop on their thread's clock
  (`src/cluster/thread.ts`), so work booked before the stop can end after it.
- The node accounts for memory and disk (`src/cluster/account.ts`, task 04); the
  metrics are recorded by `src/cluster/metrics.ts` (task 07); `stopNode` is in
  `src/cluster/` and each engine's `sim.ts`.
- Check first what happens to the work a stopped node had booked past *t*: its units
  are lost and done again elsewhere, so that work never happened on the stopped node.
  Decide whether to cut it from the node's log at *t* or to leave it out when the
  series are cut, and say why in the Log. Other nodes' metrics must not change: a
  transfer from the stopped node to another node that ends after *t* is a question to
  answer in the Log too.

## Acceptance criteria

1. After `stopNode(n)` at time *t*, node *n*'s frame shows 0 bytes of memory and disk
   used, at that step and every later one. Checked by: a unit test in `test/cluster/`
   and a test of both engines in `test/execution/` that stops a node holding blocks
   on its disk (a sort that spills, or shuffle files).
2. After the stop, node *n*'s series are 0 in every span that starts at or after *t*,
   for every metric, at every later step. Checked by: a unit test in `test/cluster/`
   with work booked past *t*, and the same engine test as criterion 1.
3. The nodes that were not stopped get the same metrics as before this change, and
   every query returns the same rows. Checked by: the existing metrics and recovery
   tests passing, and a check in the engine test that another node's series are those
   of a run with no change (or reasoned in the Log if that can't be compared).
4. `README.md`'s Metrics bullet says what a stopped node's series show. Checked by:
   reading it.
5. The type check, `npm test` and `npm run build` pass, and the Nodes tab shows a gone
   node with 0 disk used and flat charts after the stop, in a browser for both
   engines.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
