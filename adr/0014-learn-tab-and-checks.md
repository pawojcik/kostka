# 0014: The Learn tab: tutorials as data, checks in a worker the page can stop

- **Status:** Accepted (2026-12-05)
- **Project:** `work/extend-kostka/spec.md`
- **Affects:** `src/extend/` (`tutorial.ts`, `checks.ts`, `run-checks.ts`,
  `tutorials/`), `src/ui/` (`check-worker.ts`, `checks-client.ts`, `session.ts`,
  `app/learn.tsx`, `app/learn-state.ts`, `main.tsx`), `tools/build.mjs`

## Context

The workbench's tutorials only showed what the engine does; none let the reader write
code. With extensions (ADR 0013), the reader's code can be loaded. What was missing:
a way to say, step by step, whether that code is right, a way to run it that can't
hang the workbench, and a screen to write it in.

## Decision

A **tutorial** is data in the repository: steps, starter code, one reference
solution per step, and **checks**. A check is a named test that runs queries on a
fresh Database with the reader's extension installed, and compares what comes back
with SQLite or with a table of expected values. The workbench's **Learn** tab shows a
tutorial's steps, an editor and the checks' results. A step opens only once every
check of the step before passes. The checks run in a **check worker**: a fresh Web
Worker per run, which the page stops after 20 s. Code whose checks pass can be
installed into the engine's worker and used in any query tab.

The first tutorial is `timestamp_diff(unit, start, end)`, in three steps.

## Design

```mermaid
sequenceDiagram
  participant P as Learn tab (page)
  participant C as check worker (fresh per run)
  participant E as engine worker (Session)
  P->>C: run step n's checks on the reader's code
  Note over C: in-memory Database and reference SQLite, install, run, uninstall
  C-->>P: each check's result, as soon as it has run
  Note over P: after CHECK_LIMIT_MS (20 s) the page stops C;<br/>checks with no result are "stopped"
  P->>E: installExtension(code, tutorial id), once every check passed
  P->>E: info (completion and the reference list the new functions)
```

- `extend/tutorial.ts`: `Tutorial` and `Step` (title, instructions, the API members
  it uses, starter code added at a `// @step <n>` marker and never over the reader's
  code, an `example` query for "Try it in a query"). The starter and the solutions
  are source text, not modules: tests read them from disk, and `npm run build` copies
  them to `docs/tutorials/<id>/` for the page.
- `extend/checks.ts`: `Check`, `CheckContext`, `CheckFailure`, the helpers, and the
  limits on what a failure says (10 differing rows, 2 KB). It doesn't import the
  loader, so the page can import the tutorials without bundling sucrase.
  `extend/run-checks.ts`: `runChecks(tutorial, step, source, env, onResult?)`
  installs the source, runs the step's checks and every earlier step's in order, and
  uninstalls the source whatever happened. A check that throws something other than a
  `CheckFailure` fails with its message, and the rest still run. The caller gives the
  Database and the reference `SqlDb`, so the same code runs in Node (`node:sqlite`)
  and in the check worker (sqlite-wasm).
- `ui/checks-client.ts`: `runStepChecks` takes the Worker constructor and the timer
  as parameters (tests use fakes). It keeps the results that came before a check that
  never ends, and terminates the worker at the end of every run.
- The Session gains `installExtension(code, name)` and `uninstallExtension()`. One
  extension at most is installed in the engine's worker, and a failed install leaves
  none.
- The Learn tab keeps each tutorial in `localStorage` (`kostka.learn.<id>`): the
  code, the code each step started with (for Reset step), the steps passed, and
  whether the code passed its last run of checks. Editing clears that last flag. At
  load, the page installs the code into the engine's worker only if that last run
  passed, so code that hung the page isn't installed again.
- Every reference solution passes its steps' checks, and each step's starter fails
  one of them. Each check fails on a solution broken the way it is about. All of this
  runs on CI (`test/extend/`).

## Consequences

- A reader can write, check and use a function without leaving the browser, and a
  new tutorial is a folder of data and checks that CI tests.
- A loop that never ends in the checks is stopped; one in a query on the engine's
  worker is not (ADR 0013), which the tab says.
- Checks run every earlier step's checks too, so a run takes longer as a tutorial
  grows. The local test tier runs a subset of the broken copies (`pick`), and the
  full tier runs them all.
- The page's bundle has the tutorials' data and the API's docs, not the loader or the
  engine (`test/architecture.test.ts`).

## Alternatives considered

- **Checks in the engine's worker**: a loop that never ends would hang the workbench,
  and a half-installed extension would be left behind.
- **One reference solution per tutorial**: a later step rewrites code an earlier one
  wrote, so the earlier steps' code can't be cut out of the final file.
- **Tutorial files bundled as text** (`with { type: "text" }`): Node 24 imports them
  as modules without an error unless a flag is given, so the build copies them
  instead.
