---
id: 02-affected-tests
status: approved
depends_on: [01-local-tier]
origin: planned
---

# 02: Running only the affected tests

## Goal

`npm run test:changed` runs, in the local tier, only the test files that depend on a
file changed since `HEAD` (or since a commit given as an argument), and says why it
runs each. Serves G3, and G5 for the README.

## Context

Read the spec's **Only the affected tests**. Start from `package.json`, `tools/` (for
how a tool script looks: a first comment, plain Node, no dependencies) and the
imports in `test/` and `src/` (relative, ending in `.ts`, `.tsx` in `src/ui/`; some
are dynamic `import("…")`). Keep the graph as a function with no git and no file
system of its own (it is given the files and their contents), so it can be tested
directly; the script around it reads git and the files.

## Acceptance criteria

1. With only `src/ui/app/tutorial.tsx` changed, the graph selects exactly the test
   files that import it, transitively, and the tests that read `src/` as text
   (`test/architecture.test.ts`); with only `README.md` changed, none; with
   `package.json` or an unknown file in `test/helpers/` changed, all of them. Each
   selected file comes with the changed file it reaches. Checked by:
   `test/tools/affected-tests.test.ts`, on a small graph made in the test and on the
   repository's real graph.
2. Dynamic imports and imports through `test/helpers/` are followed: a test that reaches
   a changed file only through a helper is selected. Checked by: the same test file.
3. `npm run test:changed` takes the changed files from git (staged, unstaged and
   untracked since `HEAD`, or since a given commit with `-- <commit>`), prints which
   files it runs and why, runs them in the local tier with its runner
   (`tools/test.mjs`), and exits 1 when a test fails and 0 when all pass; with no affected file it prints that and exits 0. Checked by: running it
   with a change to `src/ui/app/tutorial.tsx`, with a change to `README.md`, and with a
   test made to fail.
4. `README.md`'s Tests explains `npm run test:changed` and its limit (most tests
   reach `src/node.ts`). Checked by: review.
5. The type check passes, `npm test` passes, and `npm run build` succeeds.

## Log

### Round 1: implementation (2026-12-02)

Commits: `bdadff0` (test:changed, its graph and tests, README, AGENTS), `ae6065c` (a
clear error when git does not know the commit).

Assumptions checked:
- `src/ui/app/tutorial.tsx` is imported only by `src/ui/main.tsx`, which no test
  imports, so "the test files that import it, transitively" is the empty set today
  (`grep -rn tutorial test` finds nothing). The real-graph test asserts both: its only
  importer is `src/ui/main.tsx`, and the selection is empty. A non-empty case on the
  real graph is `src/ui/app/charts.ts` → exactly `test/ui/charts.test.ts`.
- Dynamic imports in the code are type positions (`import("../../catalog/meta.ts").X`);
  they are followed anyway (harmless, and a real `await import()` is covered by the
  small graph). Tests also reach files through `new URL("…", import.meta.url)`
  (`test/helpers/golden.ts` → `test/fixtures/golden-kostka.json`): followed too, so a
  change to the golden fixture runs the golden test.

Departures from the spec:
- The script is `tools/affected-tests.ts`, not `.mjs`: `tsconfig.json` includes
  `tools/` but not JS files, so a `.ts` module is type-checked and can be imported by
  its test with types (precedent: `tools/taxi-sample.ts`). The graph functions are
  exported; the git and file system part runs only when it is the program
  (`import.meta.main`).
- It runs the selected files with plain `node --test <files>` (KOSTKA_TESTS=local,
  the compile cache), not through `tools/test.mjs`'s 4 groups, so it exits with
  `node --test`'s exit code as the criterion says.
- `test/architecture.test.ts` reads `src/` as text, not through imports, so it is not
  selected by a change in `src/` it doesn't import. Selecting it on every `src/`
  change would contradict criterion 1 (tutorial.tsx → exactly its importers). The
  README states this limit; `npm test` and CI still run it.
- I also added `npm run test:changed` to `AGENTS.md`'s Commands (one item; task 03
  rewrites the workflow).

Criteria:
1. `test/tools/affected-tests.test.ts`: "affectedTests on a small graph" (view.tsx →
   exactly its importer; README → none; package.json, package-lock.json,
   tsconfig.json → every; an unknown `test/helpers/new.ts` → every, a placed helper
   does not) and "on the repository's real graph" (tutorial.tsx → none, with its only
   importer checked; charts.ts → charts.test.ts; README → none; package.json and
   `test/helpers/unknown.ts` → every test file; src/node.ts → most). Each selected
   file carries the changed files it reaches (`changed`), asserted in every case.
2. Same file: "a test that reaches a changed file only through a helper and a dynamic
   import is selected" (`test/api/api.test.ts` → `test/helpers/db.ts` →
   `src/api.ts` → `import("./ui/app/lazy.ts")`), and the fixture through a helper's
   URL. Mutations checked: dropping `import(` from the pattern fails 3 tests;
   disabling the `test/helpers/` rule fails 2.
3. Runs: a change to `src/ui/app/tutorial.tsx` → "No test file reaches a file changed
   since HEAD: nothing to run.", exit 0; a change to `README.md` → the same, exit 0;
   a change to `src/ui/app/charts.ts` → "1 test file reaches …
   test/ui/charts.test.ts (reaches src/ui/app/charts.ts)", 9 pass, exit 0; an
   untracked `test/ui/fail.test.ts` made to fail → selected, 1 fail, exit 1;
   `-- HEAD~1` → "package.json changed since HEAD~1 … all 43 test files run";
   `-- nosuchcommit` → git's error and what to do, exit 2; two arguments → usage,
   exit 2.
4. `README.md`, Tests: a paragraph "Only the affected tests" and "Its limits"
   (`src/node.ts` reaches both engines; imports only, so the architecture test); also
   the intro's command list and the layout's `tools/` lines.
5. The type check passes; `npm test`: 351 tests, 351 passed, 45.3 s; `npm run build`
   succeeds.

Criteria changed: none.

Gotchas:
- The worktree guard refuses a Bash call that mixes `git checkout` with other
  commands (and any `git -C`): run each git command in its own call.
- `pkill -f affected-tests.ts` killed the agent's own shell (its command line holds
  the pattern), exit 144. Stop processes by pid.
- The worktree agent can't edit the task file in the main checkout (known learning):
  this Log entry is in the scratchpad for the orchestrator to paste.

### Round 2: answers to review 1 (2026-12-02)

Commit: `0a9848c`.

1. **Should fix: when everything is selected, run the local tier's runner.** Done, and
   for every selection, not only `every`. `tools/test.mjs` now takes test files as
   arguments and runs them in min(4, files) groups side by side (no arguments: every
   file, as before). `test:changed` runs `node tools/test.mjs` with no files when
   everything is selected, and with the selected files otherwise, and exits with its
   code. Run: a change to `tools/test.mjs` → "all 43 test files run", 4 groups,
   355 passed in 48.6 s (50.5 s wall), against 68 s with plain `node --test` in the
   review.
2. **Should fix: one function reads the files.** `readSources(root)` is exported from
   `tools/affected-tests.ts` and used by `main()` and by the real-graph test. A new
   test checks that it reads the `.ts`/`.tsx` files of `src/`, `test/`, `tools/`, with
   their text, and nothing else.
3. **Note: tools/test.mjs runs every test.** Added to `RUNS_EVERY_TEST`, with a test
   that the list is exactly package.json, package-lock.json, tsconfig.json and
   tools/test.mjs, and that each one selects every test file. The other `tools/` files
   don't take part in a test run: `build.mjs` and `tla.mjs` are other commands, and
   `affected-tests.ts` decides only which files `test:changed` runs; its own test
   imports it, so a change to it selects that test.
4. **Note: imports in comments and strings.** The header comment and the README now
   say they can only select more tests, never fewer.

Plus the gap from the orchestrator: **test/architecture.test.ts is now selected by any
change under `src/`.** The rule is explicit: `READS_AS_TEXT` in
`tools/affected-tests.ts` (`{ test: "test/architecture.test.ts", dir: "src/" }`).
Tests: on the small graph, a change under `src/` selects it with that changed file; a
change in `test/` or under `srcx/` doesn't; without the file the rule selects nothing.
On the real graph, a test checks that `test/architecture.test.ts` still reads `src/`
as text (`readdirSync`, `join(root, "src")`). Mutation: dropping the rule fails 3
tests. README: the limit paragraph now says that changes under `src/` run the
architecture test; the remaining limit is that `src/node.ts` reaches most tests, and
then the run takes about as long as `npm test`.

**Criteria changed** (I can't edit the task file from the worktree; please apply them):
- 1, old: "With only `src/ui/app/tutorial.tsx` changed, the graph selects exactly the
  test files that import it, transitively; …" New: "With only `src/ui/app/tutorial.tsx`
  changed, the graph selects exactly the test files that import it, transitively, and
  the tests that read `src/` as text (`test/architecture.test.ts`); …". Why: the
  architecture test reads every file under `src/`, so a change to any of them can
  break it; the orchestrator asked for this rule.
- 3, old: "… runs them in the local tier, and exits with `node --test`'s exit code;
  …". New: "… runs them in the local tier with its runner (`tools/test.mjs`), and
  exits 1 when a test fails and 0 when all pass; …". Why: the review asked to run
  through `tools/test.mjs` (the local tier is run in groups since task 01), which
  exits 1 on any failure, not with one `node --test`'s code.

Checks:
- `test/tools/affected-tests.test.ts`: 23 pass.
- Runs:
  - tutorial.tsx changed → "test/architecture.test.ts (reaches
    src/ui/app/tutorial.tsx)", 1 group, 10 passed, exit 0.
  - README.md changed → "nothing to run", exit 0.
  - charts.ts changed, plus an untracked failing test → 3 files, 3 groups, 19 passed,
    1 failed, exit 1.
  - tools/test.mjs changed → every file, 4 groups, 355 passed, exit 0.
- The type check passes; `npm test`: 355 passed, 43.2 s; `npm run build` succeeds.

Gotchas:
- The worktree guard refuses a Bash call that contains `git` among other commands,
  and a long Python heredoc that edits files: use the Edit tool for multi-place edits,
  and run git on its own.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-02 23:24 | 9 | 85k |

### Round 1: review of bdadff0..ae6065c (2026-12-02)

**Verdict:** Approved

Checks run in the worktree: the type check passes; `npm run build` succeeds; `npm test`:
351 tests, 351 passed, 45.1 s.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | tutorial.tsx → its importers; README → none; package.json, unknown helper → all; each with its changed file | Met, tested | `test/tools/affected-tests.test.ts`: "affectedTests on a small graph" (all cases) and "on the repository's real graph" ("src/ui/app/tutorial.tsx: …", "README.md: none; package.json and an unknown file in test/helpers/: every test file"). The real tutorial.tsx case is empty because only `src/ui/main.tsx` imports it; the test checks that fact too, and `charts.ts` gives a non-empty real case. Mutation: following direct imports only (no `todo.push`) fails 7 tests. |
| 2 | dynamic imports and imports through `test/helpers/` followed | Met, tested | same file: "a test that reaches a changed file only through a helper and a dynamic import is selected". Mutation: dropping `import` from the `IMPORT` pattern fails 3 tests. |
| 3 | the script: git changes, prints why, local tier, exit code; none → exit 0 | Met, not tested | ran it myself: tutorial.tsx changed → "No test file reaches … nothing to run.", exit 0; README.md changed → same, exit 0; `charts.ts` staged plus an untracked failing test → both selected with their reasons, 9 pass, 1 fail, exit 1; `nosuch` → git's error and what to do, exit 2; two arguments → usage, exit 2. A test is not practical: it needs a git repository with staged, unstaged and untracked changes, and the criterion names runs as its check. |
| 4 | README's Tests explains test:changed and its limit | Met | `README.md`, Tests: "Only the affected tests" and "Its limits" (`src/node.ts`, and imports only, so `test/architecture.test.ts`). |
| 5 | type check, `npm test`, `npm run build` | Met | run above. |

Departures from the spec (`.ts` instead of `.mjs`; plain `node --test` instead of
`tools/test.mjs`; the architecture test not selected by `src/` changes): the reasons
hold. The spec's Affects line still names `tools/affected-tests.mjs`; the orchestrator
should note the change in the spec's "Changes during execution".

#### Domain concepts

None: the change is a tool in `tools/`, outside the engine's layers. Its public pieces
(`importsOf`, `affectedTests`, `describeAffected`, the `Affected` union) have a clear
header comment, typed results, an exhaustive switch, and direct tests with no git and
no file system.

#### Findings

1. **Should fix**: `tools/affected-tests.ts:173`
   - **What:** when every test file is selected (`kind: "every"`, or a change that
     most files reach, such as `src/node.ts`), it runs plain `node --test` on all of
     them, one process per file. I timed that on this machine: 68 s, against 45 s for
     `npm test`. So `test:changed` is slower than `npm test` exactly when it selects
     everything, and over the 60 s the local tier is meant to take (task 01 found the
     same).
   - **Why:** G3 says it runs "in the local tier"; since task 01 the local tier is
     also how it is run (`tools/test.mjs`, 4 groups), not only `KOSTKA_TESTS=local`.
   - **Do:** in the `every` case, run `node tools/test.mjs` and exit with its code
     (and say so in the header comment and README). For a large `some` selection,
     consider the same groups (`--test-isolation=none` side by side), or at least
     state in the README that a large selection is no faster than `npm test`.
2. **Should fix**: `test/tools/affected-tests.test.ts:119-127` and
   `tools/affected-tests.ts:158-165`
   - **What:** the real-graph test reads `src/`, `test/` and `tools/` with its own copy
     of the script's file-reading loop. If the script's loop changed (another folder,
     `.mjs` files), the test would still pass on its own copy.
   - **Why:** AGENTS.md / review rules: no copied logic; a test must fail when what
     it checks breaks.
   - **Do:** export one function from `tools/affected-tests.ts`, for example
     `readSources(root: string): Map<string, string>`, use it in `main()` and in the
     test, and keep `affectedTests` itself free of the file system as it is.
3. **Note**: `tools/affected-tests.ts:27`
   - **What:** `tools/test.mjs` is not in the graph (only `.ts` and `.tsx` files are
     read), so a change to it, which changes how the local tier runs, selects no
     test. The spec's list of files that run everything doesn't name it, so this is
     not a criterion miss.
   - **Do:** optionally add `tools/test.mjs` to `RUNS_EVERY_TEST`, with a test case.
4. **Note**: `tools/affected-tests.ts:51`
   - **What:** the `IMPORT` pattern also matches `from "./…"` inside comments and
     strings (the test file's own fixtures, for example). This can only select more
     tests, never fewer, so it is safe; the header comment could say so in one line.
| 1 | review | 2026-12-02 23:34 | 4 | 68k |
| 2 | implement | 2026-12-02 23:38 | 5 | 121k |

### Round 2: review of ae6065c..0a9848c (2026-12-02)

**Verdict:** Approved

Checks run in the worktree: the type check passes; `npm run build` succeeds; `npm test`:
355 tests, 355 passed, 45.1 s (46 s wall); `test/tools/affected-tests.test.ts`: 23 pass.

#### Earlier findings

1. **Resolved.** `tools/affected-tests.ts:191-199` runs `node tools/test.mjs` (no files
   when everything is selected, the selected files otherwise) and exits with its code.
   `tools/test.mjs` takes files as arguments and runs min(4, files) groups.
2. **Resolved.** `readSources(root)` is exported and used by `main()` and by the
   real-graph test; a test checks what it reads and that it reads nothing else.
3. **Resolved.** `tools/test.mjs` is in `RUNS_EVERY_TEST`, with a test that pins the
   list and one per file that it selects every test file.
4. **Resolved.** The header comment and the README say that imports in comments and
   strings can only select more tests.

#### Acceptance criteria

The criteria 1 and 3 were changed in round 2 (the architecture test, and the runner).
The reasons hold: `test/architecture.test.ts` reads every file under `src/`, so a change
there can break it; and the local tier is run through `tools/test.mjs` since task 01.
The new criteria still show the goal.

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | tutorial.tsx → its importers and the architecture test; README → none; package.json, unknown helper → all; each with its changed file | Met, tested | `test/tools/affected-tests.test.ts`: "a test that reads src/ as text is selected by any change under src/, and only by those", "src/ui/app/tutorial.tsx: exactly the tests that import it transitively (none today), and the architecture test", "README.md: none; …", "the files that run every test are exactly these". Mutation: dropping `...read` from `hits` (`tools/affected-tests.ts:121`) fails 3 tests. |
| 2 | dynamic imports and imports through `test/helpers/` followed | Met, tested | same file, unchanged since round 1 (mutations checked then). |
| 3 | git changes, prints why, runs with `tools/test.mjs`, exit 1 / 0; none → exit 0 | Met, not tested | ran it myself: tutorial.tsx changed → "test/architecture.test.ts (reaches src/ui/app/tutorial.tsx)", 1 group, 10 passed, exit 0; README.md changed → "nothing to run", exit 0; an untracked failing test → selected, "1 failed", exit 1. A test is not practical: it needs a git repository with staged, unstaged and untracked changes, and the criterion names runs as its check. |
| 4 | README explains test:changed and its limit | Met | `README.md`, Tests: the paragraph on `test:changed`, `READS_AS_TEXT`, `RUNS_EVERY_TEST`, the runner, and "Its limit" (`src/node.ts`). |
| 5 | type check, `npm test`, `npm run build` | Met | run above. |

#### Domain concepts

None: the change is in `tools/`, outside the engine's layers. The new exports
(`READS_AS_TEXT`, `SOURCE_DIRS`, `readSources`) are typed, `readonly`, explained in
the header comment, and tested directly.

#### Findings

5. **Note**: `tools/test.mjs:27-32`
   - **What:** its new argument handling (given files, min(4, files) groups) is
     checked only by the runs above, not by a test. That is the same as the rest of
     this runner, which spawns processes and has no test of its own.
   - **Do:** nothing needed now; if the runner grows more rules, move the choice of
     files and groups into a function and test it.
6. **Note**: the spec's Affects line still names `tools/affected-tests.mjs`; the
   orchestrator should record the `.ts` file, the runner taking files, and the
   `READS_AS_TEXT` rule in the spec's "Changes during execution".
| 2 | review | 2026-12-02 23:43 | 2 | 66k |
