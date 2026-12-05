// Running a step's checks in a worker the page can stop: the messages between the
// page and the check worker (check-worker.ts), and the page's side of a run,
// `runStepChecks`. Every run gets a fresh worker, and a timer that stops it after
// CHECK_LIMIT_MS: the reader's code may loop forever, and nothing else can stop
// synchronous code in a worker. A check the worker did not answer before the end
// (the limit, or the worker failing) is reported as stopped or failed, so every
// check of the run has a result.
//
// The worker answers each check as soon as it has run, in the order runChecks
// runs them (the step's checks after every earlier step's), so the page keeps the
// results that came before a check that never ends. The page checks that order (the
// worker sends what runChecks reports, which is in order by construction).
//
// The Worker constructor and the timer are parameters, so a test drives a run with a
// fake worker and a fake clock; the page gives the real ones. Only types come from
// extend/ here, so the page's bundle does not take in the engine.

import { internal } from "../core/errors.ts";
import type { CheckResult } from "../extend/checks.ts";
import { stepOf, type Tutorial } from "../extend/tutorial.ts";

/** How long a run of the checks may take before the page stops its worker. */
export const CHECK_LIMIT_MS = 20_000;

/** The message of a check the page stopped. */
export const STOPPED_MESSAGE = `stopped: the checks took longer than ${CHECK_LIMIT_MS / 1000} s; look for a loop that never ends`;

/** What the page asks the check worker: run the checks of `step` of the tutorial
 * `tutorial` (its id) on `code`. */
export interface CheckRequest {
  readonly tutorial: string;
  readonly step: number;
  readonly code: string;
}

/** What the check worker answers: each check's result, in order, then `done`; or
 * `error` when the checks could not run at all (the worker failed to start, or the
 * request was wrong). */
export type CheckMessage =
  | { readonly kind: "result"; readonly result: CheckResult }
  | { readonly kind: "done" }
  | { readonly kind: "error"; readonly message: string };

/** A check's result as the page shows it: what the worker answered, or stopped. */
export type StepCheckResult =
  | CheckResult
  | { readonly check: string; readonly step: number; readonly status: "stopped"; readonly message: string };

/** A started check worker: the part of a Worker a run uses. */
export interface CheckWorker {
  postMessage(request: CheckRequest): void;
  terminate(): void;
}

/** What a run listens to from its worker: each message, untyped as it comes, and a
 * failure (the worker could not load, or threw outside the checks), with the
 * browser's message if it gave one. */
export interface CheckListener {
  message(data: unknown): void;
  error(message: string | null): void;
}

/** What a run needs from outside: a fresh check worker that tells `listener` what
 * happens, and a timer that calls `fn` after `ms` unless the function it returns
 * cancels it. `startWorker` must not call the listener before it returns (a real
 * Worker never does): the run sets its timer only after. */
export interface CheckRunner {
  startWorker(listener: CheckListener): CheckWorker;
  setTimer(fn: () => void, ms: number): () => void;
}

/** The checks a run of step `step` answers, in the order they run. A step that does
 * not exist is a RangeError. */
export function checksOf(tutorial: Tutorial, step: number): { readonly check: string; readonly step: number }[] {
  stepOf(tutorial, step);
  return tutorial.steps.slice(0, step).flatMap((s, i) => s.checks.map((c) => ({ check: c.name, step: i + 1 })));
}

/** Runs the checks of step `step` of `tutorial` on `code` in a fresh check worker,
 * and resolves with a result for every check, in order, once the worker is done,
 * fails, or runs out of time. The worker is terminated then, in every case. A
 * worker that answers out of order, more than it was asked, or a message that is not
 * a CheckMessage, is a bug: the run rejects. */
export function runStepChecks(tutorial: Tutorial, step: number, code: string, runner: CheckRunner): Promise<StepCheckResult[]> {
  const expected = checksOf(tutorial, step);
  if (!expected.length) throw internal(`step ${step} of ${tutorial.id} has no checks`);
  const results: StepCheckResult[] = [];
  return new Promise<StepCheckResult[]>((resolve, reject) => {
    let over = false;
    // Stops the worker and the timer, once: a message that comes after is ignored.
    const stop = (): boolean => {
      if (over) return false;
      over = true;
      cancel();
      worker.terminate();
      return true;
    };
    // Ends the run: every check without a result gets `rest`.
    const end = (rest: (c: { check: string; step: number }) => StepCheckResult): void => {
      if (!stop()) return;
      results.push(...expected.slice(results.length).map(rest));
      resolve(results);
    };
    const fail = (e: Error): void => {
      if (stop()) reject(e);
    };
    const failed = (message: string) => (c: { check: string; step: number }): StepCheckResult => ({ ...c, status: "failed", message, line: null });
    const listener: CheckListener = {
      message: (data) => {
        if (over) return;
        if (!isCheckMessage(data)) return fail(internal(`the check worker sent ${JSON.stringify(data)}`));
        switch (data.kind) {
          case "result": {
            const want = expected[results.length];
            const got = data.result;
            if (!want || want.check !== got.check || want.step !== got.step) {
              return fail(internal(`the check worker answered ${got.check} (step ${got.step}) where ${want ? `${want.check} (step ${want.step})` : "no more checks"} was due`));
            }
            results.push(got);
            return;
          }
          case "done":
            if (results.length !== expected.length) return fail(internal(`the check worker was done after ${results.length} of ${expected.length} checks`));
            return end(failed("")); // every check has its result: `end` adds none
          case "error":
            return end(failed(`the checks could not run: ${data.message}`));
          default: {
            const never: never = data;
            return fail(internal(`unknown message ${JSON.stringify(never)}`));
          }
        }
      },
      error: (message) => end(failed(`the checks could not run: the check worker failed${message ? `: ${message}` : ""}; reload the page and try again`)),
    };
    const worker = runner.startWorker(listener);
    const cancel = runner.setTimer(() => end((c) => ({ ...c, status: "stopped", message: STOPPED_MESSAGE })), CHECK_LIMIT_MS);
    worker.postMessage({ tutorial: tutorial.id, step, code });
  });
}

/** Whether `data` (a message from the worker, untyped) is a CheckMessage. */
export function isCheckMessage(data: unknown): data is CheckMessage {
  if (typeof data !== "object" || data === null || !("kind" in data)) return false;
  switch (data.kind) {
    case "done":
      return true;
    case "error":
      return "message" in data && typeof data.message === "string";
    case "result":
      return "result" in data && isCheckResult(data.result);
    default:
      return false;
  }
}

function isCheckResult(r: unknown): r is CheckResult {
  if (typeof r !== "object" || r === null) return false;
  if (!("check" in r) || typeof r.check !== "string" || !("step" in r) || typeof r.step !== "number" || !("status" in r)) return false;
  if (r.status === "passed") return true;
  return r.status === "failed" && "message" in r && typeof r.message === "string" && "line" in r && (r.line === null || typeof r.line === "number");
}

/** Whether `data` (a message to the worker, untyped) is a CheckRequest. */
export function isCheckRequest(data: unknown): data is CheckRequest {
  return typeof data === "object" && data !== null &&
    "tutorial" in data && typeof data.tutorial === "string" &&
    "step" in data && typeof data.step === "number" &&
    "code" in data && typeof data.code === "string";
}

declare const __BUILD__: string;

/** The runner the page uses: a module Worker of docs/check-worker.js (with the build
 * stamp, as rpc.ts does, so a browser never runs a cached worker of an older build),
 * and setTimeout. */
export function browserRunner(): CheckRunner {
  const stamp = typeof __BUILD__ === "string" ? __BUILD__ : "dev";
  const url = new URL(`./check-worker.js?v=${stamp}`, import.meta.url);
  return {
    startWorker: (listener) => {
      const worker = new Worker(url, { type: "module" });
      worker.onmessage = (e) => listener.message(e.data);
      worker.onerror = (e) => listener.error(e.message || null);
      return worker;
    },
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
}
