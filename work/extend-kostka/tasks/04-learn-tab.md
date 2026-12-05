---
id: 04-learn-tab
status: approved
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

### Round 1: implementation (2026-12-05)

Commits: `aa9db7d` (one commit on `task/extend-kostka/04-learn-tab`). CI passed:
https://github.com/pawojcik/kostka/actions/runs/47528660507.

**What was built**

- `src/ui/app/learn-state.ts` (new, pure): `LearnState` (`code`, `passed`,
  `lastRunPassed`, `starts`: the code each opened step started with),
  `readState`/`writeState` (`kostka.learn.<id>`; a missing, corrupt or
  unreadable value reads as null, and the page starts the tutorial over; a refused
  write returns false and the page toasts once), `stepStatus`, `currentStep`,
  `openStep` (merges the step's starter at its marker with `addStepStarter` the
  first time the step opens), `edited`, `resetStep`, `afterRun`.
- `src/ui/app/learn.tsx` (new): the Learn tab (list of tutorials, steps, the
  instructions and API members, the editor, Run checks with `runStepChecks` and
  `browserRunner()`, results, Next step, Try it in a query, Reset step with
  `confirm`, Show solution beside the code, Reference from `API_DOCS`), and
  `installSavedCode()`, which `main.tsx` calls at boot after `settings`.
- `src/ui/editor.ts`: a `CodeEditor` class (TypeScript via
  `@codemirror/lang-javascript`, `markErrors` with `setDiagnostics` from
  `@codemirror/lint`), sharing the SQL editor's theme.
- `src/ui/main.tsx`: the Learn tab next to Tables. `src/ui/app/tutorial.tsx`: the
  Tutorial menu's "Extend kostka" group.
- `src/extend/api.ts`: the docs list is exported as `API_DOCS` (`kostka.docs` is
  still a copy of it), for the Reference panel.
- README: the Learn tab, the editors, the Tutorial menu's group, `Step.example`.

**Departures from the design**

- `Step` gains `example: string`: the query "Try it in a query" opens. The task
  says "the step's example SQL", but no step had one. The examples run over the
  NYC taxi `trips` table (the check tables exist only in the check worker), and
  Try it loads the NYC taxi tables first when `trips.pickup_time` is missing, as
  the scenarios do. Every step has one (step 1 minutes, step 2 months to a date,
  step 3 `'Hour'` with `group by`), since Try it is offered after any step.
- The saved state also holds `starts` (the code each step started with): Reset
  step needs it. `lastRunPassed` means "the code as it is passed its last run":
  editing the code makes it false, so edited, unchecked code is never installed at
  load.
- The page bundle now imports `extend/tutorials/` (the steps, instructions and
  check names) and `extend/api.ts`, which bring in sucrase and the function
  registry: about 87 KB more in `app.js` (measured with esbuild, minified). The
  engine is still not in it.

**Acceptance criteria**

1. Headless Chromium over CDP, `.cache/learn-cdp.mjs` (kept in the scratchpad as
   `/tmp/claude-1000/s/388874564606/scratchpad/learn-cdp.mjs`, output in
   `.../scratchpad/cdp-run.out`), against `npm run build` served by
   `python3 -m http.server`: phases `fresh step1 loop syntax step2 reload`:
   - step 2 `locked/disabled` after the starter fails (`["failed" x4]`), `open`
     after solution-1.ts passes (`["passed" x4]`);
   - `while (true) {}` in `install`: during the run a click on Reference
     re-renders at once; after 20.2 s every check is `stopped` ("stopped: the
     checks took longer than 20 s; look for a loop that never ends"); the page
     still answers;
   - `const x = ;` on line 4: every check fails with "does not parse: line 4,
     column 13", and line 4 (only) has `.cm-lintRange-error`, with one gutter
     marker;
   - after a reload, the editor holds the same code (read from CodeMirror's
     state) and the steps are `["passed","passed","open"]`.
2. Phases `step3 tryit afterReload failedReload`: Try it opens a query tab with
   step 3's example; compiled and run to the end on kostka (5 rows, 1.05 s
   simulated) and on the Spark-style engine (5 rows, 993 ms); typing
   `timestamp_d` in its editor offers `timestamp_diff` with
   `timestamp_diff(unit string, start timestamp, end timestamp) → int`. After a
   reload, a new query using `timestamp_diff` returns rows. After code without the
   function failed its checks and a reload, the query fails with "unknown function
   'timestamp_diff'".
3. Phases `solution reset`: Show solution shows solution.ts (read only:
   `contentEditable` false) and the reader's code is unchanged; Reset step on step
   3, after the confirm dialog (accepted by CDP), puts back solution-2.ts, the code
   step 3 opened with.
4. `test/ui/learn-state.test.ts` (44 tests): read/write round trip and key; a
   missing value; storage that throws; 19 corrupt values; locked steps given the
   steps passed (and relocking); `currentStep`; `openStep` merging step 2's starter
   at its marker, at the end without the marker, no starter, a locked step, a step
   past the next; `edited`, `resetStep`; `afterRun` (passed, failed, stopped,
   later steps kept, code edited during the run, malformed results). Each rule
   broken one at a time (`.cache/mutate.sh`: 11 mutations) fails at least one
   test.
5. Type check passes, `npm run test:changed -- main` (135 tests) passes,
   `npm run build` and `npm run lint:prose -- main` pass; CI passed (run above).

`CodeEditor` and the Preact components have no Node unit tests (no DOM in the
tests, as for the SQL editor); the CDP run covers them.

**Gotchas**

- CodeMirror draws only the lines in the window's view, even when the editor
  itself does not scroll: reading `.cm-line` text gives part of a long file. The
  CDP script reads `.cm-content`'s `cmTile.view.state.doc` instead.
- The worktree guard refuses heredocs in shell commands and `git add` combined
  with other commands; write scripts to files.

### Round 1: review of aa9db7d (2026-12-05)

**Verdict:** Changes needed (1 blocking)

**CI:** https://github.com/pawojcik/kostka/actions/runs/47528660507 on `aa9db7d`:
passed.

Checks run in the worktree: the type check, `npm run build`,
`npm run lint:prose -- main` and `npm run test:changed -- main` (135 tests) pass.
`.cache/mutate.sh` run again: each of its 11 mutations of `learn-state.ts` fails at
least one test. The CDP script (`.cache/learn-cdp.mjs`, a copy in the scratchpad)
and its output (`.cache/cdp-run.out`) were read; every phase the criteria name is
there and asserts the outcome (statuses read from `data-status`, the editor's text
read from CodeMirror's state, rows and the error message read from the query tab).
I did not run Chromium again.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | locking, a loop stopped, a syntax error marked, kept after reload | Met, tested | CDP run, phases `fresh step1 loop syntax step2 reload` |
| 2 | Try it on both engines, completion, reload installs or not | Met, tested | CDP run, phases `step3 tryit afterReload failedReload` |
| 3 | Reset step, Show solution | Met, tested | CDP run, phases `solution reset` |
| 4 | pure parts unit-tested | Met, tested | `test/ui/learn-state.test.ts`: "readState and writeState", "stepStatus", "openStep", "afterRun" |
| 5 | type check, tests, build, CI | Met, tested | the checks above; CI run above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `LearnState`, `StepStatus`, `KeyValueStore` (`learn-state.ts`) | added | ✓ | ✓ (invariants on `passed` and `starts` stated and checked by `isState`; bugs are `internal`) | ✓ |
| `Step.example` (`extend/tutorial.ts`) | added | ✓ | ✓ | only step 3's example is run (CDP): finding 1 |
| `CodeEditor`, `LineError` (`ui/editor.ts`) | added | ✓ | ✓ | no DOM in Node tests; covered by the CDP run (line 4 marked) |
| `API_DOCS` (`extend/api.ts`) | changed (exported) | ✓ | ✓ | existing test that `kostka.docs` agrees with the members |

#### Findings

1. **Blocking**: `src/extend/tutorials/timestamp-diff/tutorial.ts:29`, `:54`
   - **What:** each step now has an `example` query, which Try it opens after that
     step, but no test runs steps 1 and 2's examples (the CDP run tries only step
     3's). A typo in one, or a column the taxi `trips` table doesn't have, would
     reach a reader as a failing query. I ran all three by hand with each step's
     solution over the taxi data (20, 2 and 5 rows), so they work today.
   - **Why:** AGENTS.md, Code and tests: new functionality has a test; a test is
     practical here.
   - **Do:** in `test/extend/timestamp-diff.test.ts`, add a test that, for every
     step, installs that step's solution (`solution-1.ts`, `solution-2.ts`,
     `solution.ts`), creates an empty or small `trips` table with the taxi schema
     (`SCHEMA.trips` from `src/loaders/taxi/load.ts`, with a few rows so it is fast
     enough for the local tier), runs `step.example` and asserts it gives no error
     (and rows, if you insert some), then uninstalls. Assert the loop reached all
     three steps.
2. **Should fix**: `README.md:1826`
   - **What:** the edited App paragraph is left with a short line, `(pipelines)" or
     "Spark-style`, then the rest of the sentence on the next line.
   - **Why:** LEARNINGS.md, "Edited paragraphs are left wrapped badly".
   - **Do:** rewrap that paragraph to 85 columns.
3. **Note**: `src/ui/app/learn.tsx:438`
   - **What:** `tryIt` refuses when `S.busy`, but sets `S.busy` only while it loads
     the taxi tables, not while it installs the code and asks for `info`. A second
     click during the install starts a second install. Harmless today (the Session
     installs one extension at a time), so no change is required.
4. **Note**: `src/ui/app/learn.tsx:398`
   - **What:** `errorLines` (one mark per line, the first message) is page logic
     without a unit test; the CDP run covers it (one marked line, one gutter
     marker). Moving it to `learn-state.ts` would let a unit test check it, if you
     touch the file anyway.

### Round 2: answers to review 1

Commit `ad362d1`. CI: https://github.com/pawojcik/kostka/actions/runs/47530295701
passed.

1. **Blocking (examples untested):** fixed. `test/extend/timestamp-diff.test.ts`,
   "each step's example query runs over the NYC taxi trips with that step's
   solution, on both engines": it makes `trips` with `SCHEMA.trips` from
   `loaders/taxi/load.ts` and 3 rows, installs each step's solution, runs
   `step.example` on kostka and on spark, asserts rows, uninstalls, and asserts
   that the loop ran steps `[1, 2, 3]`. With step 2's example broken (`pickup` in
   place of `pickup_time`), it fails with "unknown column 'pickup'". The file now
   takes about 11.5 to 12.4 s alone (3 runs), so `SLOW_FILES` says 11.8 (it said
   9.6).
2. **Should fix (README wrap):** fixed. The App paragraph is rewrapped from
   "per query" to "a banner". My round 1 fix of it never reached the commit: the
   guard refused the command it was in.
3. **Note (Try it while busy):** done. `tryIt` now sets `S.busy` from the install
   to the new query tab, so the button is disabled and a second click is refused.
   An install error and a failure to load the taxi tables now have messages of
   their own.
4. **Note (errorLines):** done. It moved to `learn-state.ts`, with a test in
   `test/ui/learn-state.test.ts` ("errorLines": one mark per line, the first
   message, in order; results with no line, passed and stopped ones mark nothing).

**The orchestrator's point (sucrase in the page bundle):** done. `app.js` went
from 844.4 KB to 782.7 KB (-61.7 KB, built by `npm run build`). esbuild's
metafile now shows no sucrase and no `extend/load.ts` or `extend/extension.ts` in
the page. The page reached the loader through the tutorials' checks:
`extend/checks.ts` held `runChecks`, which imports `installExtension`. The fix:

- `runChecks` (and its `failed`) moved to a new `src/extend/run-checks.ts`.
  `checks.ts` keeps what a check is, its result, `CheckEnv` and the helpers checks
  use (`expectRows`, `referenceRows`, `loadTables`, `cutMessage`), and does not
  import the loader. The check worker and the tests import `runChecks` from
  `run-checks.ts`.
- `messageOf` moved from `extend/load.ts` to `core/errors.ts`, so the page, the
  check worker and `extend/` share it without importing the loader.
- A new test in `test/architecture.test.ts`, "the workbench's page does not
  bundle the loader": it follows the imports from `ui/main.tsx` that stay in a
  bundle (not `import type`) and asserts it reaches neither `extend/load.ts` nor
  `extend/extension.ts`. Two more asserts show the check sees something: the page
  reaches `extend/tutorials/index.ts`, and the check worker reaches
  `extend/load.ts`. With a value import of `load.ts` put back into `checks.ts`,
  the test fails and names `src/extend/load.ts`.
- README ("Tutorials and checks") says where `runChecks` lives, and why.

Checks: the type check, `npm run test:changed -- main` (590 tests, 61.4 s),
`npm run lint:prose -- main` and `npm run build` pass. The CDP run
(`.cache/learn-cdp.mjs`) passes again on the new build: 39 PASS, "all passed"
(output in `/tmp/claude-1000/s/388874564606/scratchpad/cdp-run2.out`).

**Gotcha:** the worktree guard refuses a whole command when any part of it names
git with other commands, Python heredocs included. So an edit in the same command
is lost without notice: run git in calls of its own.

### Round 2: review of aa9db7d..ad362d1 (2026-12-05)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47530295701 on `ad362d1`:
passed.

Checks run in the worktree: the type check, `npm run build`,
`npm run lint:prose -- main` and `npm run test:changed -- aa9db7d` (590 tests)
pass. The new architecture test was broken on purpose (a value import of
`load.ts` put into `checks.ts`): it fails and names `src/extend/load.ts`. I did not
run Chromium again; the commit changes only how Try it handles busy and errors, and
the implementor's CDP run on the new build passed.

#### Earlier findings

1. **Resolved.** `test/extend/timestamp-diff.test.ts`, "each step's example query
   runs over the NYC taxi trips with that step's solution, on both engines": every
   step's example, on kostka and spark, asserts rows, and asserts the loop ran
   steps 1 to 3. `SLOW_FILES` updated.
2. **Partly resolved:** see finding 5.
3. **Resolved.** `tryIt` is busy from the install to the new query tab.
4. **Resolved.** `errorLines` is in `learn-state.ts`, with a test of its branches.

The split of `runChecks` into `run-checks.ts` and `messageOf` into
`core/errors.ts` is a clean move (the body is unchanged), every importer was
updated, and README says why the split exists.

#### Acceptance criteria

Unchanged from round 1: all five met and tested. Criterion 5 holds on `ad362d1`
(CI above).

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `run-checks.ts` (`runChecks`) | moved out of `checks.ts` | ✓ | ✓ | `test/extend/checks.test.ts` (unchanged tests) |
| `messageOf` (`core/errors.ts`) | moved from `extend/load.ts` | ✓ | ✓ | used by the loader's tests |
| `errorLines` (`learn-state.ts`) | moved from `learn.tsx` | ✓ | ✓ | ✓ |

#### Findings

5. **Should fix**: `README.md:1836`
   - **What:** the App paragraph is still left with a short line: "Run, a history
     slider over every step, a banner" ends at about 50 columns, and the sentence
     goes on at "saying what the step shown did" on the next line.
   - **Why:** LEARNINGS.md, "Edited paragraphs are left wrapped badly".
   - **Do:** rewrap the App paragraph through its end, so that no line before the
     last is short.
6. **Should fix**: `src/extend/checks.ts:79`
   - **What:** moving `runChecks` out deleted the doc comment of `cutMessage`
     ("`message`, cut to at most MAX_MESSAGE_BYTES of UTF-8, saying so when it
     is.") and the blank line before it, so it now sits right after `CheckEnv`'s
     closing brace with no comment.
   - **Why:** AGENTS.md, Code and tests: comments say what a function does.
   - **Do:** put the blank line and the doc comment back above `cutMessage`.
7. **Should fix**: `src/ui/app/learn.tsx:192`
   - **What:** the outer `catch` of `tryIt` says "The NYC taxi tables, which the
     example queries, could not be loaded", but it also catches a failure of
     `call("info")` and of `refreshTables()`, which have nothing to do with the
     taxi tables.
   - **Why:** AGENTS.md, Writing: errors say what happened.
   - **Do:** wrap only `await call("loadTaxi", null)` in the taxi message's
     `try`, or make the outer message neutral ("Try it in a query failed: …").
8. **Note**: `src/extend/run-checks.ts:14`, `:69`
   - **What:** two blank lines after the imports, and a blank line at the end of
     the file. Remove one of each.

### Round 3: answers to review 2

Commit `415334f`. CI: https://github.com/pawojcik/kostka/actions/runs/47531093199
passed.

5. **Should fix (README wrap):** fixed. The whole App bullet is rewrapped to 85
   columns by a script that never breaks inside a code span. `git diff
   --word-diff` shows no word changed, only line breaks. A line before the last is
   shorter than 75 columns only where the next word is a long code span.
6. **Should fix (`cutMessage`'s comment):** fixed. The blank line and its doc
   comment are back.
7. **Should fix (Try it's message):** fixed. Only `loadTaxi` is wrapped in the
   taxi message's `try`. A failure of `info` or `refreshTables` says "Try it in a
   query failed: …". An install error keeps its own message.
8. **Note (blank lines in `run-checks.ts`):** done. One blank line after the
   imports, and none at the end of the file.

Checks: the type check, `npm run lint:prose -- main`, `npm run build` and
`npm run test:changed` (109 tests) pass. I read `git diff` before committing.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-05 14:50 | 23 | 192k |
| 1 | review | 2026-12-05 15:14 | 3 | 97k |
| 2 | implement | 2026-12-05 15:18 | 12 | 236k (cumulative) |
| 2 | review | 2026-12-05 15:31 | 3 | 74k |
| 3 | implement | 2026-12-05 15:30 | 5 | 245k (cumulative) |
