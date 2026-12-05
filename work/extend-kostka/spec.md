# Extend kostka: an extension API and the Learn tab

- **Status:** Done (2026-12-05)
- **Affects:** `src/extend/` (new), `src/core/functions/registry.ts`, `src/ui/`
  (`session.ts`, `worker.ts`, a new check worker, `app/learn.tsx`,
  `app/tutorial.tsx`, `main.tsx`), `tools/build.mjs`, `tools/ci.ts`,
  `test/extend/` (new), `test/architecture.test.ts`, `README.md`, `AGENTS.md`
  (Layout), `package.json` (two new dependencies)

## Context

kostka is meant to be learned from, and one of the best ways to learn an engine is
to add something to it. Today you can only do that by cloning the repository. The
workbench has guided tutorials, but they only show what the engine does; none of
them lets the reader write code.

Adding a scalar function is already one `register({...})` call
(`core/functions/registry.ts`), but nothing outside the source tree can make that
call. The workbench's engine runs in a Web Worker built by esbuild into one bundle
with no module paths, so code typed in the browser can't `import` kostka's files.

This is the first of two projects. This one builds the machinery: an extension API,
a way to load TypeScript typed in the browser into the engine, a Learn tab that
walks through a tutorial step by step and checks each step before the next one
opens, and a first tutorial, `timestamp_diff`. The second project
(`window-functions-tutorial`) adds window functions as a long tutorial. That one
needs hooks in the parser, the analyzer, the plan, the rules and both engines'
planners, and it extends the API this project starts. This project adds only the
part of the API that its own tutorial uses: functions.

## Goals

1. **G1:** An **extension** is a TypeScript module whose default export is
   `install(kostka)`. `kostka` is the **extension API**: one object, with a doc for
   each member, through which the extension registers what it adds. An extension
   installed into a Database adds its functions to queries on every engine, and to
   completion and the function reference. Uninstalling it removes them. Loading a
   new version of it removes the old one first.
2. **G2:** The workbench has a **Learn** tab. It shows a tutorial's steps, the
   current step's instructions, a TypeScript editor holding the reader's code, and
   the results of the step's **checks**. A step's checks run in a separate worker
   the page can stop. The next step opens only once every check of the current one
   passes. The code and the steps passed are kept between visits.
3. **G3:** Code whose checks pass can be used in queries. It is installed into the
   engine's worker, and its functions work in any query tab, on both engines, until
   the page loads code that fails, or the reader removes it.
4. **G4:** A tutorial, "Add a function: `timestamp_diff`", in three steps. The reader
   ends with `timestamp_diff(unit, start, end)` working in queries. Each step's
   checks fail on the starter code and pass on the reference solution, which lives in
   the repository and is tested by CI.

## Non-goals

- The hooks window functions need (syntax, analyzer, plan nodes, rules, planners,
  operators): the next project adds them to the same API.
- Type checking the reader's code in the browser. TypeScript 7 is a native program
  with no JavaScript API, so types are only stripped. Mistakes show up as failed
  checks or errors with a line number.
- Completion of the `kostka` API in the editor. The Learn tab shows a reference panel
  instead.
- Several files per tutorial: one file per tutorial here (the next project may need
  more).
- Sandboxing the reader's code. It runs in the page's own workers, with the page's
  rights, like code typed in the browser's console. A function that loops forever in
  a query tab hangs the engine's worker until the page is reloaded; see Failures and
  limits.
- Keeping extensions deterministic: an extension that reads `Math.random()` or the
  clock breaks the "same run, step for step" promise. The tutorial says so; nothing
  enforces it.
- Moving the built-in functions to the extension API: they stay as they are.
- Installing extensions through `openDatabase` in Node for users; tests do it
  through the same API.

## Design

### Where it sits

`src/extend/` is a new layer between `api/` and `ui/`. It may import from the
layers above it (here only `core/` and `api/`), and only the UI and tests import
it. That is its place in the Layout's import order, which
`test/architecture.test.ts` checks.

In the onion it is an outer ring, not a new domain. The extension points themselves
belong to the domain, in the modules they extend: `register` and `unregister` stay
in `core/functions/registry.ts` (and in the next project, the parser's and the
planners' hooks go into `sql/` and each engine). `extend/` only wires the outside
into them:

- `api.ts` and the scope are a facade: they gather the domain's existing hooks into
  one `kostka` object and record what an install added, so it can be removed. They
  add no behaviour to the domain.
- `load.ts` is infrastructure: it strips types and imports a module. Real IO could
  replace it (a file on disk in Node).
- `tutorials/` and `checks.ts` are content and a test harness, as `loaders/` holds
  datasets and their queries.

The domain never imports `extend/`. When an extension needs something the domain
can't do, the hook goes into the domain module, and `extend/` only exposes it.

```mermaid
flowchart TD
  ui["ui/: Learn tab (app/learn.tsx), Session, engine worker, check worker"]
  extend["extend/: the extension API, the loader, tutorials and their checks"]
  api["api/: Database"]
  core["core/functions/: the function registry"]
  ui --> extend
  extend --> api
  extend --> core
  ui --> api
```

`src/extend/`:

- `api.ts`: `createApi(scope)` builds the `kostka` object for one install. Here it
  has `kostka.functions` (`register`, `overloads`, `strict`, `lookup`),
  `kostka.errors.ExecutionError`, `kostka.time` (`DAY_US` and the µs per second,
  minute and hour), and `kostka.docs`: the list of members with their signatures and
  docs, which the reference panel shows. The object is frozen. Each member is listed
  in `docs`, and a test checks that the two agree.
- `extension.ts`: `Extension`, an installed extension. `installExtension(source,
  name)` transpiles, loads and installs it and returns an `Extension`, whose
  `uninstall()` removes everything it registered. One scope records what one install
  registered.
- `load.ts`: TypeScript source to a module: sucrase (`transforms: ["typescript"]`,
  which keeps line numbers), then `import()` of a `data:text/javascript` URL. The
  same path runs in Node (tests) and in the browser.
- `tutorials/`: each tutorial is a folder: `tutorial.ts` (its steps), `starter.ts`
  (the code the reader starts from), `solution.ts` (the reference solution, an
  extension like any other) and `checks.ts`. `tutorials/index.ts` lists them.
- `checks.ts`: what a check is and how a step's checks run (`runChecks`).

### The extension API and its scope

```ts
// what the reader writes
export default function install(kostka: Kostka): void {
  kostka.functions.register({
    name: "timestamp_diff", category: "date", doc: "…",
    signature: "timestamp_diff(unit string, start timestamp, end timestamp) → int",
    resolve: kostka.functions.overloads([
      { args: ["string", "timestamp", "timestamp"], returns: "int", impl: … },
    ]),
  });
}
```

- `register` refuses a name that is already registered, built in or by another
  extension. It throws an `ExtensionError` (a new `KostkaError`): "timestamp_diff is
  already a function; pick another name or uninstall the extension that added it".
  Today's `register` replaces a function silently; for built-ins that stays as it is.
- The registry gains `unregister(name)`. Only a scope calls it, and only for a name
  it registered (an assertion).
- The evaluator of every function an extension registers is wrapped. A
  `KostkaError` passes through. Anything else becomes an `ExtensionError` naming the
  function and the extension's line where it is known ("timestamp_diff (your
  extension, line 12) failed: Cannot read properties of undefined"). It is not
  reported as a kostka bug.
- `install` must return nothing, or a promise that resolves within the time limit.
  If it throws, everything it had registered until then is removed, and the error is
  reported with its line.

### Loading

```mermaid
sequenceDiagram
  participant P as Learn tab (page)
  participant C as check worker
  participant E as engine worker (Session)
  P->>C: runChecks(tutorial, step, code)
  Note over C: transpile, import, install into a fresh in-memory Database
  C-->>P: each check: passed, or failed with its message
  Note over P: a timer stops C after the time limit
  P->>E: installExtension(code) once every check passed
  E-->>P: the functions it added
  P->>E: info (completion and reference now list them)
```

- **The check worker** (`src/ui/check-worker.ts`, built to `docs/check-worker.js`)
  starts a fresh one for every run of the checks. It opens an in-memory Database
  (sqlite-wasm `:memory:`, a `MemoryFileStore`, every engine), installs the code
  and runs the step's checks one after another. It answers with each check's result.
  The page stops it when the checks are done, or when the time limit runs out. Then
  every check without a result is reported as "stopped: the checks took longer than
  20 s; look for a loop that never ends".
- **The engine worker** gets two Session calls: `installExtension(code)`, which
  uninstalls the one installed before, if any, then installs this one; and
  `uninstallExtension()`. A failed install leaves no extension installed and says
  why. At most one extension is installed in the engine worker at a time.

### Checks

```ts
interface Check {
  readonly name: string;   // what it shows: "hours between two timestamps"
  run(ctx: CheckContext): Promise<void>;   // throws CheckFailure to fail
}
interface CheckContext {
  readonly db: Database;   // fresh, in memory, the tutorial's tables loaded
  readonly reference: SqlDb;   // SQLite, for the expected answer of a query
  query(sql: string, engine?: string): Promise<QueryResult>;
}
```

- A failure says what was run, what was expected and what came back. For rows, it
  shows at most the first 10 that differ.
- `runChecks(tutorial, step, source)` installs the source, runs each check of the
  step in order, and uninstalls it at the end. One check failing doesn't stop the
  others. A failed install fails every check with the install's error.
- A step's checks include every earlier step's checks, so a later edit that breaks
  an earlier step shows up.
- The same `runChecks` runs in Node (in `test/extend/`, with `node:sqlite`) and in
  the check worker (with sqlite-wasm), through the catalog's `SqlDb` interface.

### The Learn tab

The workbench gets a **Learn** tab next to Tables. It opens on the list of tutorials;
the Tutorial menu lists them too, under "Extend kostka". A tutorial's page has:

- **Steps**, down the left: each one locked, open or passed.
- **Instructions** for the current step: its goal, what to do, and the parts of the
  `kostka` API it uses.
- **The editor**: CodeMirror with `@codemirror/lang-javascript` in TypeScript mode.
  The code is one file and carries over from step to step. A step may add starter
  code of its own, which is inserted at a marked place, never over the reader's code.
- **Run checks**, and the results: one line per check, green or red, a failure's
  message under it, and the error's line marked in the editor.
- When every check passes: **Next step**, and **Try it in a query**. The second one
  installs the code into the engine worker and opens a query tab with an example.
- **Reset step** (back to the code this step started with, after a confirmation),
  **Show solution** (the reference solution, read only, beside the reader's code),
  and **Reference** (the `kostka` API's members, from `kostka.docs`).

Each tutorial is kept in `localStorage` under `kostka.learn.<tutorial>`: the code,
the steps passed, and whether the code passed its last run of checks. When the page
loads, it installs the code into the engine worker only if that last run passed.
That way code that hung the page is not installed again on reload.

### The tutorial: `timestamp_diff`

`timestamp_diff(unit string, start timestamp, end timestamp) → int` gives the
number of whole `unit`s from `start` to `end`, rounded toward zero. It is negative
when `end` is before `start`. A date argument widens to a timestamp (its midnight),
and a null argument gives null. The unit ignores case. An unknown unit is an
`ExecutionError` that lists the units, as `date_trunc` does.

- **Fixed units:** `microsecond`, `millisecond`, `second`, `minute`, `hour`, `day`,
  `week`: `trunc((end − start) / µs per unit)`.
- **Calendar units:** `month`, `quarter`, `year`. Let `m = (Y2 − Y1) × 12 + (M2 −
  M1)`. If `end ≥ start` and end's day of the month and time of day come before
  start's, then `m − 1`. If `end < start` and they come after, then `m + 1`. A
  quarter is `trunc(m / 3)`, a year `trunc(m / 12)`. So 2024-01-31 to 2024-02-29 is 0
  months: the month isn't complete.

The steps:

1. **Register the function (fixed units).** Starter: an `install` with a TODO. The
   checks: the function exists with that signature; seconds, hours and days between
   pairs of timestamps, compared with SQLite (`(unixepoch(e) − unixepoch(s)) / n`,
   integer division, which rounds toward zero); a negative interval; microseconds.
2. **Calendar units.** The checks: a table of expected values (month ends, a leap
   year, end before start, the same day of the month with an earlier time, quarters
   and years), plus every check of step 1.
3. **Nulls, dates, errors, and a query.** The checks: a null argument gives null; a
   date argument; an unknown unit fails with an ExecutionError that names the units;
   `Hour` works like `hour`; a query over a table of trips (`group by` the hours
   between pickup and dropoff) gives the same rows as SQLite on kostka and on the
   Spark-style engine.

### Failures and limits

- **The time limit for checks:** 20 s per run, after which the page stops the check
  worker. A loop that never ends can't hang the page.
- **Code size:** 64 KB at most. Longer code is refused before it is loaded, with a
  message.
- **A run's output:** at most 10 differing rows per failure, 2 KB per message.
- **In the engine worker** nothing can stop synchronous code. A function that loops
  forever in a query hangs the engine's worker. The Learn tab says so, and the
  reload rule above keeps that code from coming back.
- **A syntax error** (from sucrase) fails the install with its line and column, and
  the editor marks the line.
- **An extension's function failing mid-query** stops the query with the
  `ExtensionError` (see the scope). A stopped query is shown like any other failed
  query.

### Compatibility

- Without an extension, nothing changes: queries, results, simulated times and the
  golden fixture stay the same.
- `register` refuses a duplicate name only for extensions; built-ins still register
  as before.
- Two new dependencies: `sucrase` and `@codemirror/lang-javascript`, both pinned like
  the others. The user approved them on 2026-12-04.
- The new test folder `test/extend/` gets a group in `tools/ci.ts`.
  `test/architecture.test.ts` learns the new layer and its allowed imports.

### Workbench and docs

- The Learn tab, as above. The Tutorial menu lists the extension tutorials.
- `README.md`: a new section "Extending kostka (`extend/`)" on the API, the loader,
  the scope, the checks and how to write a tutorial. The Layout gets `extend/`, and
  the Workbench section describes the Learn tab. The Functions section points to
  extensions.
- `AGENTS.md`'s Layout pointer: no change beyond `README.md`. The principle "the
  shared layers never import an engine" also holds for `extend/` (which reaches
  engines only through the Database).

## Exit criteria

1. (G1) An extension that registers a function `f` and is installed into a Database
   makes `select f(…)` return the expected rows on kostka and on the Spark-style
   engine. After `uninstall()`, the same query fails with an AnalysisError for an
   unknown function. Checked by: a test in `test/extend/`. Tasks: 01.
2. (G1) Installing an extension that registers a name that already exists (`upper`)
   fails with an ExtensionError naming it, and leaves no function of that extension
   registered (a second function it registered before the clash is gone too).
   Checked by: a test in `test/extend/`. Tasks: 01.
3. (G1) Installing a second version of an extension through the engine worker's
   Session removes the first one's functions: a function only the first registered is
   unknown afterwards. Checked by: a Session test in `test/ui/session.test.ts`.
   Tasks: 03.
4. (G1) A function of an extension that throws a TypeError in a query stops the
   query with an ExtensionError that names the function and the extension's line,
   on both engines. Checked by: a test in `test/extend/`. Tasks: 01.
5. (G1) Source with a syntax error fails to install with an ExtensionError that names
   its line and column. Source whose default export is not a function fails with an
   error saying `install` is missing. Checked by: a test in `test/extend/`. Tasks:
   01.
6. (G1) Every member of the `kostka` object appears in `kostka.docs`, and every entry
   of `kostka.docs` is a member. Checked by: a test in `test/extend/`. Tasks: 01.
7. (G1) A function an extension adds appears in the Session's `info().functions` (so
   completion and the reference list it) while the extension is installed, and not
   after it is uninstalled. Checked by: a Session test. Tasks: 03.
8. (G4) For each step of the `timestamp_diff` tutorial, `runChecks` on the starter
   code (with the reader's code of the earlier steps taken from the solution) fails
   at least one of the step's own checks, and `runChecks` on the reference solution
   passes every check. Checked by: a test in `test/extend/`, with node:sqlite. Tasks:
   02.
9. (G4) Each check of the `timestamp_diff` tutorial fails on a solution broken in the
   way it is about (rounding away from zero, the month rule without the day-of-month
   adjustment, a unit that ignores case not handled, null not propagated): one broken
   copy per check, each failing that check. Checked by: a test in `test/extend/`.
   Tasks: 02.
10. (G4) The reference solution's `timestamp_diff` gives the values in the
    tutorial's table, and the same rows as SQLite for fixed units over the trips
    table, on both engines and with a node stopped mid-query (recovery). Checked by:
    a test in `test/extend/`. Tasks: 02.
11. (G2) `runChecks` reports a check that throws something other than a CheckFailure
    as failed with that error's message, and runs the checks after it. Checked by: a
    unit test of `runChecks`. Tasks: 02.
12. (G2) In the workbench (Chromium), the Learn tab's `timestamp_diff` tutorial:
    - step 2 is locked while step 1's checks fail, and opens once they pass;
    - code with `while (true) {}` in `install` is stopped after the time limit, every
      check is reported as stopped, and the page still answers;
    - a syntax error marks its line in the editor;
    - the code and the steps passed are still there after a reload.
    Checked by: a run with headless Chromium over CDP. Tasks: 03, 04.
13. (G3) In the workbench, after step 3 passes, "Try it in a query" opens a query tab
    whose `timestamp_diff` query runs and returns rows on both engines, and
    completion offers `timestamp_diff` with its signature. After a reload the
    function still works. Code that last failed its checks is not installed after a
    reload. Checked by: a run with headless Chromium over CDP. Tasks: 04.
14. Without an extension, the golden fixture (`test/api/golden.test.ts`) and
    `test/api/sql-vs-sqlite.test.ts` pass unchanged. Checked by: `npm test` and CI.
    Tasks: 01, 02, 03, 04.

## Alternatives considered

- **The reader edits kostka's real source in the browser**, with the worker rebuilt
  by esbuild-wasm. That is the most realistic, but it ships the whole source and
  about 10 MB of wasm. Checking a step means checking an arbitrary edited codebase.
  And it needs no clean interfaces, which is half the point.
- **The reader writes plain JavaScript** (no dependency to strip types): the
  reader's code would differ from kostka's own TypeScript, and the examples couldn't
  show the types they are about.
- **esbuild-wasm to transpile**: about 10 MB, where sucrase is about 200 KB and keeps
  line numbers.
- **Checks in the engine worker**: a loop that never ends would hang the workbench,
  and a half-installed extension would be left behind. A separate worker that the
  page stops can't do either.
- **One project for the API, the Learn tab and window functions**: the loading and
  checking machinery would be judged only through the biggest tutorial, and its risks
  would show up late.

## Unreachable goals

None.

## Changes during execution

- **One reference solution per step** (task 02): `solution-1.ts`, `solution-2.ts` and
  `solution.ts`, not one `solution.ts`. Step 3 changes code that step 1 wrote, so the
  earlier steps' code can't be cut out of the final file; the starter of a step is
  checked with the solution of the step before it.
- **Tutorial files reach the browser as files** (task 02): the build copies each
  tutorial's source text to `docs/tutorials/<id>/`, since Node 24 imports `with {
  type: "text" }` as a module without an error unless a flag is given.
- **`installExtension(code, name)`** (task 03): the Session's call takes the
  extension's name too, since every error message names it; the Learn tab passes the
  tutorial's id. `runChecks` gains an optional `onResult`, so the check worker sends
  each result as it is known and the results before a check that never ends are kept.
- **A step's example query, and the code each step started with** (task 04): `Step`
  gains `example`, the SQL "Try it in a query" opens (over the NYC taxi `trips`
  table, loaded first if it is missing). The saved state also keeps the code each step
  started with, for Reset step; editing the code marks it as not checked, so it is not
  installed when the page loads.
- **Ad hoc task 05, the local tier under a minute again**: after task 04 merged,
  `npm test` took 61-69 s on the Pi in 3 runs in a row, over the minute AGENTS.md
  promises; the project's new test files added most of it.
