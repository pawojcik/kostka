---
id: 04-learn-tab
status: in-progress
depends_on: [02-checks-and-timestamp-diff, 03-session-and-check-worker]
origin: planned
---

# 04: The Learn tab

## Goal

A reader can take the `timestamp_diff` tutorial in the workbench, from the first step
to using the function in a query:

- step by step, each step opening only when the one before passes its checks;
- with the code kept between visits.

Serves G2 and G3.

## Context

- Read the spec: "The Learn tab", "Failures and limits", "Workbench and docs".
- New: `src/ui/app/learn.tsx`. The tab is "Learn", next to Tables
  (`src/ui/main.tsx`). It opens on the list of tutorials
  (`src/extend/tutorials/index.ts`); the Tutorial menu (`src/ui/app/tutorial.tsx`)
  lists them under "Extend kostka".
- The editor: CodeMirror with `@codemirror/lang-javascript` in TypeScript mode. Add
  the dependency, pinned (approved in the spec). See how `src/ui/editor.ts` sets up
  the SQL editor. Mark an error's line (from a failed install or a check's error)
  with `@codemirror/lint`, which is already a dependency.
- The page's parts: steps (locked, open, passed), instructions, the editor, Run
  checks with results, Next step, Try it in a query, Reset step (after a
  confirmation), Show solution (read only, beside the reader's code), and Reference
  (from `kostka.docs`).
- Runs checks with task 03's `runStepChecks`. "Try it in a query" calls
  `installExtension`, then `info` again (for completion), and opens a query tab with
  the step's example SQL. Look at how the existing tutorials open a query.
- `localStorage` key `kostka.learn.<tutorial>`: the code, the steps passed, and
  whether the last run of checks passed. At boot (`main.tsx`), install the code into
  the engine worker only if that last run passed. Say on the tab that a function that
  loops forever in a query hangs the engine until the page is reloaded.
- `README.md`: the Learn tab in the Workbench section, and the Tutorial menu's new
  group.

## Acceptance criteria

1. In headless Chromium, on the Learn tab's `timestamp_diff` tutorial:
   - step 2 is locked while step 1's checks fail, and opens once they pass;
   - code with `while (true) {}` in `install` is stopped after the time limit, every
     check is reported as stopped, and the page still answers;
   - a syntax error marks its line in the editor;
   - the code and the steps passed are still there after a reload.
   Checked by: a run with headless Chromium over CDP (see LEARNINGS.md), its script
   and output recorded in the Log.
2. In headless Chromium, after step 3 passes, "Try it in a query" opens a query tab
   whose `timestamp_diff` query runs and returns rows on kostka and on the
   Spark-style engine, and completion offers `timestamp_diff` with its signature.
   After a reload the function still works in a query. After a reload with code whose
   last run of checks failed, the function is unknown. Checked by: a run with
   headless Chromium over CDP.
3. Reset step, after confirming, puts back the code the step started with. Show
   solution shows the reference solution without changing the reader's code.
   Checked by: the same CDP run.
4. The pure parts of the tab are unit-tested in `test/ui/`: merging a step's starter
   code at its marker; reading and writing the saved state, including a missing or
   corrupt `localStorage` value, which starts the tutorial over; and which steps are
   locked, given the steps passed. Checked by: unit tests.
5. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
