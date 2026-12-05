---
id: 03-session-and-check-worker
status: approved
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

### Round 1: implementation (2026-12-05)

Commits: d28d92e (the Session's two calls, the check worker and its client, tests,
README), 88db2d2 (a wrong answer from the worker can't hang its test; answerChecks'
error when the checks can't run), feff8fe (README's Layout). CI of feff8fe:
https://github.com/pawojcik/kostka/actions/runs/47452294822

Design:

- `Session.installExtension(code, name)` uninstalls the extension before, then
  installs; `uninstallExtension()`. The name is a parameter (the spec writes
  `installExtension(code)`): the Session doesn't know the tutorial, and the name is
  in every error message, so the page (task 04) passes the tutorial's id. It answers
  `{name, functions}`. `worker.ts` needed no change (its dispatch is by name).
- `runChecks` gained an optional `onResult(result)`, told each result as soon as it
  is known: the worker sends each one at once, so the results before a check that
  never ends are kept (criterion 4's third case needs it in the real worker). Unit
  test in `test/extend/checks.test.ts`.
- `src/ui/checks-client.ts` (the page's side; it imports only types and `stepOf`
  from `extend/`, so the page's bundle doesn't take in the engine): the messages
  (`CheckRequest`, `CheckMessage`: `result` / `done` / `error`), their guards,
  `checksOf`, `runStepChecks(tutorial, step, code, runner)`, and `browserRunner()`
  (a module Worker of `check-worker.js` with the build stamp, and setTimeout). The
  `CheckRunner` gives `startWorker(listener)` and `setTimer(fn, ms) → cancel`: the
  listener is passed in, not set as `onmessage`, since a DOM Worker's `onmessage`
  type can't be assigned to a narrower interface without a cast. A result out of
  order, too many, `done` too soon, or a message that is not a CheckMessage rejects
  the run (an assertion; both sides check the order). A worker `error` message or
  `onerror` fails the checks without a result with "the checks could not run: …";
  the limit stops them with STOPPED_MESSAGE.
- `src/ui/check-worker.ts`: `answerChecks(request, env, post)` (unit-tested in Node
  with node:sqlite), and, only where `self` exists, the onmessage that opens a fresh
  env (two sqlite-wasm `:memory:`, a MemoryFileStore, ENGINES).
- `tools/build.mjs` builds it to `docs/check-worker.js` (added to `.gitignore`);
  `WAITS` has `installExtension` and `uninstallExtension`.
- `SLOW_FILES`: `test/ui/session.test.ts` 7.9 s (was 5.7), new
  `test/ui/check-worker.test.ts` 5.9 s (each alone, local tier, on the Pi).

Criteria:

1. `test/ui/session.test.ts` › "installing a second version removes the first
   one's functions; its own work in queries" (compiling `only_first` is an
   AnalysisError "unknown function"; `only_second` and `both` run through
   compile/run). With `this.uninstallExtension()` removed from `installExtension`,
   all three extension tests fail.
2. › "info().functions lists its functions with their signatures while it is
   installed, and not after".
3. › "a failed install rejects with the ExtensionError and leaves none installed,
   not even the one before".
4. `test/ui/checks-client.test.ts` (FakeWorker, FakeClock): "a worker that never
   answers…" (not settled at 19 999 ms, all stopped at 20 000 ms, terminated once),
   "a worker that answers in time…" (results, terminated, timer cancelled), "a
   worker that answers some checks and then hangs…" (answered ones keep their
   results, the rest stopped, a late answer changes nothing). Also the error,
   onerror, out-of-order and RangeError cases, the guards and the browser timer.
   Mutations seen failing: no `cancel()`, no `terminate()`, no order check (and only
   its step part), no fill of the rest, no `results.push(got)`; and no `onResult`
   call in runChecks fails the checks and check-worker tests.
5. `npm run build` writes `docs/check-worker.js` (886 KB). Headless Chromium over
   CDP, the built workbench served by `python3 -m http.server`, with a scratch
   bundle (`.cache/browser/`, not committed) that calls
   `runStepChecks(TUTORIALS[0], 1, code, browserRunner())` on the page:
   - `solution-1.ts` (fetched from `docs/tutorials/`): the 4 checks of step 1
     passed, in 3444 ms.
   - `export default function install() { while (true) {} }`: all 4 checks
     "stopped: the checks took longer than 20 s; look for a loop that never ends",
     the run resolved after 20003 ms. At about 2, 10 and 18 s into it, clicking the
     Tables tab answered in 24, 15 and 48 ms; afterwards the status read "Ready ·
     tables are kept in this browser".
6. Type check passes; `npm run test:changed -- main` 70/70; `npm run build` passes;
   `npm run lint:prose -- main` passes. `npm test` and the full tier: the CI run
   above.

Gotchas:

- The worktree guard refused heredocs holding `${…}`, any command chaining `git`
  with `&&`, `;` or `cp`, and an Edit of the task file in the main checkout: write
  scripts with the Write tool, run git alone, and put the Log in the scratchpad.
- Debian's `chromium` wrapper adds `--disable-dev-shm-usage` itself; it worked here
  anyway. The CDP port takes about 10 s to open on the Pi: wait for it with
  `until ss -ltn | grep -q 9222`.
- A test that a run rejects on a wrong answer must also move the fake clock past
  the limit, or a mutated run that accepts the answer hangs the test instead of
  failing it.

### Round 1: review of d28d92e..feff8fe (2026-12-05)

**Verdict:** Approved with fixes

**CI:** https://github.com/pawojcik/kostka/actions/runs/47452294822 on feff8fe:
passed

Here: the type check passes, `npm run build` writes `docs/check-worker.js`
(908 KB), `npm run test:changed -- main` 542/542.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | a second install removes the first one's functions | Met, tested | `test/ui/session.test.ts`: "installing a second version removes the first one's functions; its own work in queries" |
| 2 | `info().functions` follows install and uninstall | Met, tested | `test/ui/session.test.ts`: "info().functions lists its functions with their signatures while it is installed, and not after" |
| 3 | a failed install rejects and leaves none installed | Met, tested | `test/ui/session.test.ts`: "a failed install rejects with the ExtensionError and leaves none installed, not even the one before" |
| 4 | `runStepChecks`: never answers, answers in time, answers then hangs | Met, tested | `test/ui/checks-client.test.ts`: the three "a worker that …" tests (fake worker, fake clock; 19 999 ms not settled, 20 000 ms stopped, terminated once, timer cancelled) |
| 5 | build writes the worker; Chromium run of solution and endless loop | Met, not tested | the implementor's CDP run in the Log (4 passed in 3.4 s; 4 stopped at 20 003 ms, the Tables tab answered in 15-48 ms meanwhile); a unit test can't show a real Worker being terminated in a browser. `test/ui/check-worker.test.ts` covers the worker's side in Node |
| 6 | type check, tests, build, CI | Met | the runs above |

#### Domain concepts

| concept | added or changed | purpose | contract | unit tests |
|---|---|---|---|---|
| `Session.installExtension` / `uninstallExtension` | added | ✓ (header and doc comments) | ✓ at most one installed; failure rejects with ExtensionError | ✓ |
| `runChecks(…, onResult)` | changed | ✓ | ✓ told in order, also for a failed install | ✓ `test/extend/checks.test.ts` |
| `CheckRequest`, `CheckMessage`, `StepCheckResult` and their guards | added | ✓ | ✓ order and count asserted on the page's side | ✓ |
| `runStepChecks`, `CheckRunner`, `CheckWorker`, `CheckListener` | added | ✓ | ✓ terminates in every case; out of order is an internal error | ✓ |
| `answerChecks` (check worker) | added | ✓ | ✓ | ✓ `test/ui/check-worker.test.ts` |

The name parameter of `installExtension(code, name)` differs from the spec's
`installExtension(code)`; the reason (the Session does not know the tutorial, and
the name is in every error) holds.

#### Findings

1. **Should fix** (docs): `src/ui/checks-client.ts:11` and `README.md:1757`
   - **What:** both say "Both sides check that order", but only the page checks it.
     `answerChecks` in `src/ui/check-worker.ts` posts what `runChecks` reports
     without comparing it to `checksOf(tutorial, step)`.
   - **Why:** docs say what the code does now (`AGENTS.md`, Writing).
   - **Do:** say "The page checks that order" in both places (the worker sends what
     `runChecks` produces, which is in order by construction). Rewrap and run
     `npm run lint:prose -- main`.
2. **Note** (contract): `src/ui/checks-client.ts:88-134`
   - **What:** `stop()` calls `cancel()` and `worker.terminate()`, which are declared
     with `const` after `runner.startWorker(listener)`. A runner whose worker calls
     the listener synchronously inside `startWorker` would hit a ReferenceError
     (temporal dead zone). A real Worker never does, so this can't happen now.
   - **Do (optional):** say in `CheckRunner.startWorker`'s comment that the listener
     is called only after `startWorker` returns.

### Round 2: answers to review 1

Commit 118f852. CI: https://github.com/pawojcik/kostka/actions/runs/47526676844

1. **Should fix** (docs): fixed. `src/ui/checks-client.ts`'s header and the
   README's Check worker bullet now say that the page checks the order, and that
   the worker sends what `runChecks` reports, which is in order by construction. A
   grep for "both sides" in `src/ui/`, `README.md` and `tools/` finds no other claim
   about the checks (the other hits are about joins). Rewrapped;
   `npm run lint:prose -- main` passes.
2. **Note** (contract): done. `CheckRunner`'s doc now says that `startWorker` must
   not call the listener before it returns (a real Worker never does), because the
   run sets its timer only after.

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-05 00:55 | 22 | 176k |
| 1 | review | 2026-12-05 01:17 | 2 (after a rate-limit stop) | 79k |
| 2 | implement | 2026-12-05 14:40 | 5 | 185k (cumulative) |
