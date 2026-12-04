---
id: 03-session-and-check-worker
status: in-progress
depends_on: [01-extension-api, 02-checks-and-timestamp-diff]
origin: planned
---

# 03: The engine worker installs extensions; a check worker runs checks

## Goal

The workbench's two sides of an extension work without a page:

- The engine worker's Session installs and uninstalls one extension at a time, and
  reports its functions.
- A check worker runs a step's checks in a fresh worker that the page stops after
  the time limit.

Serves G1, G2 and G3.

## Context

- Read the spec: "Loading" (the sequence diagram), "Failures and limits" (the 20 s
  limit, the message for checks that were stopped).
- Session (`src/ui/session.ts`): add `installExtension(code)` and
  `uninstallExtension()`. Installing uninstalls the one installed before, if any.
  A failed install leaves none installed and says why. `info().functions` already
  lists `allFunctions()`; check that it follows an install and an uninstall. The page
  will call `info` again after installing (task 04).
- New: `src/ui/check-worker.ts`, built to `docs/check-worker.js` (`tools/build.mjs`).
  It opens an in-memory Database (sqlite-wasm `:memory:`, a `MemoryFileStore`,
  `ENGINES`), calls `runChecks` (task 02), and posts each check's result.
- New: the page's side, for example `src/ui/checks-client.ts`:
  `runStepChecks(tutorial, step, code)` starts a fresh check worker, sets a timer for
  the limit, and terminates the worker when the results are in or the timer fires.
  Then every check without a result is reported as "stopped: the checks took longer
  than 20 s; look for a loop that never ends". Give it the Worker constructor and the
  timer as parameters, so a test can drive it with a fake worker and a fake clock
  (the page passes the real ones).
- Add the new message names to `WAITS` in `src/ui/main.tsx` where they can take a
  moment.
- `README.md`'s Workbench section: the Session's two new calls and the check worker.

## Acceptance criteria

1. Installing a second version of an extension through the Session removes the
   first one's functions: a function only the first registered is unknown afterwards,
   and one only the second registered works in a query. Checked by: a test in
   `test/ui/session.test.ts`.
2. A function an extension adds appears in the Session's `info().functions` while
   the extension is installed, with its signature, and not after
   `uninstallExtension()`. Checked by: a Session test.
3. A failed install through the Session (a syntax error) rejects with the
   ExtensionError and leaves no extension installed, not even the one installed
   before it. Checked by: a Session test.
4. `runStepChecks` with a fake worker that never answers reports every check as
   stopped once the fake clock passes 20 s, and terminates the worker. With a worker
   that answers in time, it reports the worker's results and terminates the worker.
   With a worker that answers some checks and then hangs, the answered ones keep
   their results and the rest are stopped. Checked by: unit tests with a fake worker
   and a fake clock.
5. `npm run build` writes `docs/check-worker.js`. In headless Chromium, a run of step
   1's checks on the reference solution passes every check, and on
   `export default function install() { while (true) {} }` reports every check as
   stopped after the limit, while the page still answers. Checked by: a run with
   headless Chromium over CDP (see LEARNINGS.md), recorded in the Log.
6. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
   last commit.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
