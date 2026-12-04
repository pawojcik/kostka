---
id: 01-extension-api
status: approved
depends_on: []
origin: planned
---

# 01: The extension API, its scope and the loader

## Goal

TypeScript source whose default export is `install(kostka)` can be installed into
the running process and uninstalled again. Its functions work in queries on both
engines while it is installed, and are gone afterwards. Serves G1.

## Context

- Read the spec (`work/extend-kostka/spec.md`): Design, "Where it sits", "The
  extension API and its scope", and Failures and limits (code size, syntax errors,
  an extension's function failing mid-query).
- Start from `src/core/functions/registry.ts` (`register`, `lookupFunction`,
  `allFunctions`, `overloads`, `strict`) and `src/core/errors.ts` (add
  `ExtensionError`, a `KostkaError`).
- New: `src/extend/api.ts` (`createApi(scope)`, the frozen `kostka` object with
  `functions`, `errors`, `time` and `docs`), `src/extend/extension.ts`
  (`installExtension(source, name)` returning an `Extension` with `uninstall()`, and
  the scope that records what one install registered), `src/extend/load.ts` (sucrase
  with `transforms: ["typescript"]`, then `import()` of a `data:text/javascript`
  URL).
- Add the dependency `sucrase`, pinned (approved in the spec, Compatibility).
- `register` keeps replacing a built-in silently. Only the scope's register refuses a
  name that exists. `unregister(name)` is new, and only a scope calls it, for a name
  it registered (an assertion).
- The wrapper around an extension function's evaluator: a `KostkaError` passes
  through; anything else becomes an `ExtensionError` naming the function and the
  extension's line, where the stack gives it.
- `test/architecture.test.ts`: `extend/` sits after `api/` and before `ui/`. Add a
  test that no file outside `src/extend/`, `src/ui/` and `test/` imports
  `src/extend/`, and that the shared layers' rule (no engine imports) also covers
  `extend`.
- `tools/ci.ts`: put `test/extend/` in a group of `TEST_GROUPS`.
- `README.md`: a new section "Extending kostka (`extend/`)" on the API, the scope,
  the loader and the onion placement (as the spec's "Where it sits" says), and
  `extend/` in the Layout. The Functions section points to it.

## Acceptance criteria

1. An extension that registers a function `f` and is installed makes `select f(…)`
   return the expected rows on kostka and on the Spark-style engine. After
   `uninstall()`, the same query fails with an AnalysisError for an unknown function.
   Checked by: a test in `test/extend/`.
2. Installing an extension that registers a name that already exists (`upper`) fails
   with an ExtensionError naming it. No function of that extension stays registered:
   a second function it registered before the clash is gone too. Checked by: a test
   in `test/extend/`.
3. An `install` that throws after registering a function leaves that function
   unregistered, and the error names the extension's line. Checked by: a test in
   `test/extend/`.
4. A function of an extension that throws a TypeError in a query stops the query with
   an ExtensionError that names the function and the extension's line, on both
   engines. A function that throws an `ExecutionError` (from `kostka.errors`) stops
   it with that ExecutionError unchanged. Checked by: a test in `test/extend/`.
5. Source with a syntax error fails to install with an ExtensionError that names its
   line and column. Source whose default export is not a function fails with an error
   saying `install` is missing. Source over 64 KB is refused before it is loaded.
   Checked by: a test in `test/extend/`.
6. Every member of the `kostka` object appears in `kostka.docs`, and every entry of
   `kostka.docs` is a member. The object is frozen: assigning to a member throws in
   strict mode. Checked by: a test in `test/extend/`.
7. `unregister` of a name the scope did not register fails an assertion, and so does
   uninstalling an extension twice. Checked by: a unit test.
8. `test/architecture.test.ts` fails when a file under `src/sql/` imports
   `src/extend/` (seen in a scratch edit), and passes on the change. Checked by: the
   test.
9. Without an extension, `test/api/golden.test.ts` and
   `test/api/sql-vs-sqlite.test.ts` pass unchanged. Checked by: `npm test` and CI.
10. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
    last commit.

## Log

### Round 1: implementation (2026-12-04)

**Blocked: the dependency `sucrase` could not be added.** `npm install --save-exact
sucrase@3.35.1`, and then `npm install --package-lock-only --save-exact
sucrase@3.35.1`, were both refused by the permission check ("Undermining
Oversight"): the approval in the spec reaches an agent only through the
orchestrator, which the check does not count as the user's. Editing `package.json`
by hand would be a way round that refusal, so it was not done. The user has to
install it (or allow the command), then the work below can be run and finished.

Done, in commit `cf16f20` on `worktree-agent-a7f2dccafcc498308` (local, not pushed:
CI would fail without the dependency):

- `src/core/errors.ts`: `ExtensionError` (a `KostkaError`, with `line` and `column`
  when known).
- `src/core/functions/registry.ts`: `unregister(name)` (an assertion if the name is
  not registered), `FUNCTION_CATEGORIES` (the categories as a value, so a scope can
  check an extension's untyped function). `register` is unchanged.
- `src/extend/load.ts` (sucrase, then `import()` of a `data:` URL with a
  `//# sourceURL` of its own per load, so stacks name the line and the same source
  loaded twice is two modules; 64 KB limit in UTF-8 bytes, checked first),
  `src/extend/extension.ts` (`ExtensionScope`, `installExtension`, `Extension`),
  `src/extend/api.ts` (`createApi`, `Kostka`, `ApiDoc`; deep-frozen).
- `src/engines/spark/executor/executor.ts`: `taskFailure` keeps an `ExtensionError`
  an `ExtensionError` (with its line). Before, the driver turned every `KostkaError`
  but OOM and out-of-disk into a plain `ExecutionError`, so criterion 4 could not
  hold on the Spark-style engine. Unit test of all its branches added to
  `test/engines/spark/executor.test.ts`: passes.
- `test/architecture.test.ts`: `extend` among the shared layers; a new test that no
  file under `src/` outside `extend/` and `ui/` imports `extend/`, and that
  `extend/` does not import `ui/`. Criterion 8 seen: a scratch
  `src/sql/scratch-extend.ts` importing `../extend/api.ts` made it fail with
  `src/sql/scratch-extend.ts imports src/extend/api.ts`; it passes without it.
- `tools/ci.ts`: `test/extend/` in the group `kostka-and-the-rest`.
- `README.md`: the section "Extending kostka (`extend/`)", `extend/` in the Layout,
  the Errors and Functions sections point to it.
- Tests written but **not run** (they import sucrase): `test/extend/extension.test.ts`
  (criteria 1 to 4 and 7, and unit tests of every branch of the scope),
  `test/extend/load.test.ts` (criterion 5 and the loader), `test/extend/api.test.ts`
  (criterion 6).

Departures and readings of the criteria:

- The scope also checks an extension's function's fields, what its `resolve` and
  `compile` return, and that each value it returns is of its type: its types are
  gone once loaded, and a wrong value would otherwise surface far away as a kostka
  bug.
- Criterion 4, "ExecutionError unchanged": on kostka the query throws that same
  error; on the Spark-style engine the driver wraps every task error in its own
  message, as for a built-in function's error, so the test checks an
  `ExecutionError` (not an `ExtensionError`) carrying the original message.
- A register after `install` returned (or after uninstall) is an `ExtensionError`,
  not an assertion: an extension's code can do it.

Left to do once sucrase is installed: the type check (today its only error is the
missing `sucrase` module), `node --test test/extend/*.ts`,
`npm run test:changed -- main`, the self-review's break-each-rule checks for the
extend tests, `npm run build`, the push and CI.

Gotchas: the permission check refuses `npm install` from an implementor, even with
the dependency approved in the spec. A plan that adds a dependency should have the
user install it before the task starts.

### Round 1 (continued): implementation, after the user installed the dependencies (2026-12-05)

The user ran `npm install --save-exact sucrase@3.35.1 @codemirror/lang-javascript`
in the worktree (lang-javascript 6.2.5 is for task 04; it is in this commit so that
task needs no install).

Commits: `cf16f20` (the draft above) and `16db101` (the dependencies; three test
fixes: a query needs FROM, the 64 KB case was one byte long; a unit test of the
registry's `unregister`; a check of a `compile` that is not a function;
`test/extend/extension.test.ts` in `SLOW_FILES` at 4.8 s, measured alone).
CI of `16db101`: https://github.com/pawojcik/kostka/actions/runs/47443110627

Criteria:

1. `test/extend/extension.test.ts`, "works in queries on both engines, and is
   unknown after uninstall".
2. Same file, "a name that exists fails with an ExtensionError naming it, and
   leaves none of the extension's functions" (`first_one` before the clash with
   `upper` is gone; `upper` is untouched).
3. Same file, "an install that throws after registering is undone, and the error
   names its line" (line 4), and the async case.
4. Same file, "that throws a TypeError stops the query with an ExtensionError
   naming it and its line, on both engines" (line 7) and "that throws an
   ExecutionError stops the query with that error, not an ExtensionError". On kostka
   it is the same error object. On Spark it is the driver's `ExecutionError`, which
   carries the original message, as for a built-in function's error.
5. `test/extend/load.test.ts`: "a syntax error names its line and column", "source
   over 64 KB is refused before it is loaded" (exactly 64 KB loads; one byte more is
   refused with the size message, before the syntax error it would have; the size is
   counted in UTF-8 bytes). `extension.test.ts`: "a default export that is not a
   function says install is missing".
6. `test/extend/api.test.ts`: "every member is in kostka.docs, and every doc is a
   member" and "the object is frozen: assigning to a member throws".
7. `extension.test.ts`, ExtensionScope: "unregister of a name it did not register
   fails an assertion" and "closing twice (uninstalling twice) fails an assertion"
   (both through the scope and through `Extension.uninstall`).
   `test/core/functions.test.ts`: the registry's own `unregister` assertion.
8. Seen with a scratch file in round 1 (above).
9. `npm run test:changed -- main`: 489 tests, all passed (golden and sql-vs-sqlite
   among them, unchanged). CI runs the full tier.
10. Type check clean; `npm run lint:prose -- main` clean; `npm run build` succeeds;
    CI: see the run above.

Break each rule: 23 mutations, one at a time, each run against the extend tests (and
the core and Spark executor tests where they apply). Every one made a test fail:
- the clash check, the close on a failed install, the KostkaError and TypeMismatch
  pass-through, the wrapping;
- the assertions in unregister, close and installed, and the refusal of a late
  register;
- the value check, the bound check, the name check, the install check, and the line
  in the install error;
- the size check and counting it in characters, the syntax error's location, the
  unique load and the sourceURL;
- a missing doc, a shallow freeze, Spark's ExtensionError branch, and the
  registry's unregister assertion.
The first run missed two of them: the bound check of a `compile` that is not a
function, and the registry's `unregister` assertion. Tests were added for both.

Gotchas: `select f()` with no FROM is an AnalysisError in kostka ("a query needs
FROM"). Write a test's queries over a table.

### Round 1: review of cf16f20..16db101 (2026-12-05)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47443110627 on
`16db1010fafcd54df2282b625ebe5105b6702c04`: passed

Checks run in the worktree: the type check is clean, `npm run build` succeeds,
`npm run lint:prose -- main` is clean, and `npm run test:changed -- main` gives
489 passed, 0 failed (52.5 s).

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | `f` works on both engines, unknown after uninstall | Met, tested | `test/extend/extension.test.ts`: "works in queries on both engines, and is unknown after uninstall" |
| 2 | a clash with `upper` fails, and no function stays | Met, tested | same file: "a name that exists fails with an ExtensionError naming it, …" (`first_one` gone, `upper` the same object) |
| 3 | `install` throws: undone, and the line named | Met, tested | same file: "an install that throws after registering is undone, …" (line 4), and the async case |
| 4 | TypeError: ExtensionError with function and line; ExecutionError passes | Met, tested | same file: "that throws a TypeError …" (line 7, both engines) and "that throws an ExecutionError …". On Spark the driver's own ExecutionError carries the message, as for a built-in's error: see note 4 |
| 5 | syntax error line and column; no `install`; over 64 KB refused first | Met, tested | `test/extend/load.test.ts`: "a syntax error names its line and column", "source over 64 KB is refused before it is loaded"; `extension.test.ts`: "a default export that is not a function says install is missing" |
| 6 | members and docs agree; frozen | Met, tested | `test/extend/api.test.ts`: "every member is in kostka.docs, …", "the object is frozen: …" |
| 7 | `unregister` of a foreign name and a second uninstall are assertions | Met, tested | `extension.test.ts`, ExtensionScope: "unregister of a name it did not register …", "closing twice …"; `test/core/functions.test.ts`: the registry's `unregister` |
| 8 | the architecture test fails on `src/sql/` importing `extend/` | Met, tested | seen again by the reviewer: a scratch `src/sql/zz-scratch.ts` importing `../extend/api.ts` made "only the workbench imports extend/" fail with that file named; removed after |
| 9 | golden and sql-vs-sqlite unchanged | Met, tested | both files untouched in the diff; they pass in `test:changed` and in CI |
| 10 | type check, tests, build, CI | Met, tested | see Checks and CI above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `ExtensionError` (`core/errors.ts`) | added | ✓ | ✓ (`line`, `column` nullable) | ✓ (through the scope and `taskFailure`) |
| `unregister` (`core/functions/registry.ts`) | added | ✓ | ✓ (assertion on an unknown name) | ✓ |
| `FUNCTION_CATEGORIES` | added | ✓ | ✓ | ✓ (bad category case) |
| `taskFailure` (Spark executor) | changed | ✓ (comment says why) | ✓ | ✓ every branch |
| `ExtensionScope` (`extend/extension.ts`) | added | ✓ | ✓ states, rules and assertions stated in the header | ✓ without the loader |
| `installExtension`, `Extension` | added | ✓ | ✓ | ✓ |
| `createApi`, `Kostka`, `ApiDoc` (`extend/api.ts`) | added | ✓ | the "frozen, so an extension can't change what another sees" claim does not hold for `lookup`: finding 1 | ✓ |
| `loadModule`, `LoadedModule` (`extend/load.ts`) | added | ✓ | ✓ | ✓ |

The layering holds: `extend/` imports only `core/` (and no engine, no `ui/`), and
only tests import `extend/`. The Spark change is the least one that lets
criterion 4 hold there, and it is tested branch by branch.

#### Findings

1. **Should fix**: `src/extend/api.ts:87` (and the claim at `api.ts:8-9` and
   `README.md:1624-1625`)
   - **What:** `kostka.functions.lookup(name)` returns the registry's own
     `ScalarFunction` object, which is not frozen (`readonly` exists only in the
     types). An extension can run `kostka.functions.lookup("upper").resolve = …`
     and change a built-in for every query; `uninstall()` does not undo it. That
     contradicts "frozen all the way down, so an extension can't change what
     another one sees".
   - **Why:** a stated contract that does not hold (AGENTS.md, Writing: docs say
     what the code does now), and uninstall should remove everything an
     extension did.
   - **Do:** make `lookup` return a frozen copy:
     `(name) => { const f = lookupFunction(name); return f && Object.freeze({ ...f }); }`.
     In `test/extend/api.test.ts`, "the object is frozen", add
     `[kostka.functions.lookup("upper"), "resolve"]` to `writes`, and change the
     assertion in "the members are the domain's hooks and units" from
     `assert.equal(lookup("upper"), lookupFunction("upper"))` to a check that the
     two have the same `name` and `resolve`. If you would rather not, reword the
     claim in both places to say what is frozen (the `kostka` object and its docs)
     and that the domain's own objects it hands out (`lookup`'s functions, the
     `ExecutionError` class) are shared.
2. **Should fix**: `README.md:1649-1651`
   - **What:** "The domain never imports `extend/`; it may import `core/` and
     `api/`, …" reads as if the domain may import `core/` and `api/`; "it" is
     meant to be `extend/`.
   - **Why:** AGENTS.md, Writing: plain, unambiguous sentences.
   - **Do:** "`extend/` may import `core/` and `api/`. The domain never imports
     it: only the UI and the tests do (`test/architecture.test.ts` checks both)."
3. **Should fix**: `test/architecture.test.ts:1-9`
   - **What:** the file's header lists the shared layers ("src/cluster,
     src/execution, src/api, src/sql or src/storage") and the other rules, but not
     `extend` nor the new rule that only `ui/` imports `extend/`.
   - **Why:** every file starts with a comment that says what it is; it must stay
     true after a change.
   - **Do:** add `src/extend` to the list, and a sentence: "Only the workbench
     (`src/ui`) imports `src/extend`, and `extend/` does not import `ui/`
     (extend-kostka, task 01)."
4. **Note**: criterion 4's "with that ExecutionError unchanged" holds on kostka
   but on the Spark-style engine the driver throws its own `ExecutionError` that
   carries the original message (as for any built-in function's error). The
   reading is reasonable and the Log states it; the orchestrator may want the
   criterion's text to say it. The kostka case could also assert that the error
   is the very object thrown (`e.cause` or identity), since the criterion says
   "unchanged".
5. **Note**: `src/extend/extension.ts:222`: the spec says `install` must return
   nothing or a promise; a non-promise return value is ignored rather than
   refused. Harmless now; the time limit for a promise belongs to the check
   worker (a later task).

### Round 2: answers to review 1 (2026-12-05)

Commit `b8235ca`. CI: https://github.com/pawojcik/kostka/actions/runs/47445228501

1. **Fixed.** `kostka.functions.lookup` now gives a frozen copy (`api.ts`), and its
   doc says so. The header of `api.ts` and the README now say what is frozen, and
   that `errors.ExecutionError` is the domain's own class, shared as it is.
   `test/extend/api.test.ts`:
   - "the members are …" checks that the copy is not the registry's object, has the
     same `name` and `resolve`, and gives undefined for an unknown name;
   - "the object is frozen" also assigns to `lookup("upper").resolve` and checks
     that the built-in is untouched.

   Broken on purpose: returning the registry's object fails 2 tests, and an
   unfrozen copy fails 1.

   **The same kind of problem elsewhere:** this fix found a real bug. Run alone,
   `api.test.ts` loads no Database, so the built-ins were never registered. The old
   `assert.equal(lookup("upper"), lookupFunction("upper"))` passed only because
   both were undefined. So a scope used without a Database would not have refused
   `upper`. `extension.ts` and `api.ts` now import `core/functions/index.ts`, which
   registers the built-ins, instead of `registry.ts`.
   "register goes into the install's scope" (`api.test.ts`, which loads no
   Database) now checks that `upper` is refused. With both imports switched back to
   `registry.ts`, 3 tests fail.
2. **Fixed.** The README sentence now reads: "`extend/` may import `core/` and
   `api/`. The domain never imports it: only the UI and the tests do
   (`test/architecture.test.ts` checks both)."
3. **Fixed.** The header of `test/architecture.test.ts` lists `src/extend` among
   the shared layers, and states the new rule.
4. **Note, taken.** On kostka, the ExecutionError test checks that the message is
   exactly the function's own. On Spark it checks that the driver's error has the
   function's `ExecutionError` as its `cause`, with that message.
5. **Note, left.** A non-promise return value of `install` is still ignored. The
   time limit for a promise belongs to the check worker (task 03).

Checks:
- the type check is clean, and `npm run lint:prose -- main` is clean;
- each extend test file and the architecture test pass when run alone;
- `npm run test:changed -- main`: 489 passed.

Gotcha: a test file that imports only `core/functions/registry.ts` sees no built-in
function. `index.ts` registers them on import. An assertion like
`lookup(x) === lookupFunction(x)` then passes as `undefined === undefined`.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 23:42 | 10 | 145k |
| 1b | implement | 2026-12-04 23:53 | 12 | 166k |
| 1 | review | 2026-12-05 00:05 | 5 | 90k |
| 2 | implement | 2026-12-05 00:10 | 11 | 188k |
