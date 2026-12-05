// What the Learn tab keeps of a tutorial between visits, and the rules for changing
// it: the reader's code, the steps passed, whether the code as it is passed its last
// run of checks, and the code each step started with. It is kept in localStorage
// under `kostka.learn.<tutorial id>` as JSON. A value that is missing or not one this
// module wrote (another version's, or edited by hand) starts the tutorial over.
//
// Every function here is pure: it takes a state and gives a new one (and errorLines
// gives the lines of a run's errors, for the editor to mark). The page (learn.tsx)
// holds the state, saves it after each change, and shows it.

import type { StepCheckResult } from "../checks-client.ts";
import type { LineError } from "../editor.ts";
import { internal } from "../../core/errors.ts";
import { addStepStarter, stepOf, type Tutorial } from "../../extend/tutorial.ts";

/** A tutorial as the reader left it. */
export interface LearnState {
  /** The reader's code: one file, carried over from step to step. */
  readonly code: string;
  /** The steps whose checks passed in the latest run that ran them, in order. */
  readonly passed: readonly number[];
  /** Whether `code`, as it is now, passed every check of its last run. Editing the
   * code makes it false. The page installs the code into the engine at load only
   * when it is true, so code that hung the page is not installed again. */
  readonly lastRunPassed: boolean;
  /** The code each step opened so far started with: `starts[0]` for step 1. Reset
   * step puts it back. Its length is the number of steps opened. */
  readonly starts: readonly string[];
}

/** A step as the list shows it: locked until every step before it has passed. */
export type StepStatus = "locked" | "open" | "passed";

/** The part of localStorage the state needs. Both calls may throw (storage turned
 * off, or full). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The localStorage key of a tutorial's state. */
export function learnKey(tutorial: Tutorial): string {
  return `kostka.learn.${tutorial.id}`;
}

/** A tutorial not started: the starter code, at step 1, nothing passed. */
export function freshState(starter: string): LearnState {
  return { code: starter, passed: [], lastRunPassed: false, starts: [starter] };
}

/** The saved state of `tutorial`, or null when there is none, or what is there is
 * not a state of this tutorial (then the tutorial starts over). */
export function readState(store: KeyValueStore, tutorial: Tutorial): LearnState | null {
  let raw: string | null;
  try {
    raw = store.getItem(learnKey(tutorial));
  } catch {
    return null; // storage turned off: nothing was kept, so the tutorial starts over
  }
  if (raw === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  return isState(data, tutorial.steps.length) ? data : null;
}

/** Saves `state` as the state of `tutorial`. Returns false when the browser refused
 * (storage turned off or full), so the page can say the code is not kept. */
export function writeState(store: KeyValueStore, tutorial: Tutorial, state: LearnState): boolean {
  try {
    store.setItem(learnKey(tutorial), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function isState(d: unknown, steps: number): d is LearnState {
  if (typeof d !== "object" || d === null) return false;
  if (!("code" in d) || typeof d.code !== "string") return false;
  if (!("lastRunPassed" in d) || typeof d.lastRunPassed !== "boolean") return false;
  if (!("starts" in d) || !Array.isArray(d.starts) || d.starts.length < 1 || d.starts.length > steps) return false;
  if (!d.starts.every((s) => typeof s === "string")) return false;
  if (!("passed" in d) || !Array.isArray(d.passed)) return false;
  const passed: unknown[] = d.passed;
  const opened = d.starts.length;
  // in order, no repeats, and only steps that were opened
  let before = 0;
  return passed.every((p) => {
    const ok = typeof p === "number" && Number.isInteger(p) && p > before && p <= opened;
    if (ok) before = p;
    return ok;
  });
}

/** Whether step `step` is locked, open or passed, given the steps passed. A step is
 * locked while any step before it has not passed, even if it passed itself once. */
export function stepStatus(tutorial: Tutorial, passed: readonly number[], step: number): StepStatus {
  stepOf(tutorial, step);
  for (let s = 1; s < step; s++) if (!passed.includes(s)) return "locked";
  return passed.includes(step) ? "passed" : "open";
}

/** The step to show when the tutorial is opened: the first one not passed, among
 * those opened; the last opened one when they all passed. */
export function currentStep(state: LearnState): number {
  for (let s = 1; s <= state.starts.length; s++) if (!state.passed.includes(s)) return s;
  return state.starts.length;
}

/** The state once step `step` is shown. A step shown for the first time gets its
 * starter code (at its marker, never over the reader's code), and what the code is
 * then is what it started with. A locked step, or one past the next to open, can't
 * be shown: that is a bug of the page. */
export function openStep(tutorial: Tutorial, state: LearnState, step: number): LearnState {
  if (stepStatus(tutorial, state.passed, step) === "locked") throw internal(`step ${step} of ${tutorial.id} is locked`);
  if (step <= state.starts.length) return state;
  if (step !== state.starts.length + 1) throw internal(`step ${step} of ${tutorial.id} opened before step ${state.starts.length + 1}`);
  const code = addStepStarter(tutorial, step, state.code);
  return { ...edited(state, code), starts: [...state.starts, code] };
}

/** The state with the reader's code changed to `code`. */
export function edited(state: LearnState, code: string): LearnState {
  if (code === state.code) return state;
  return { ...state, code, lastRunPassed: false };
}

/** The state with step `step`'s code put back as it started. */
export function resetStep(state: LearnState, step: number): LearnState {
  const start = state.starts[step - 1];
  if (start === undefined) throw internal(`step ${step} was never opened, so it has no code to put back`);
  return edited(state, start);
}

/** The state after a run of step `step`'s checks on `ranCode` gave `results` (a
 * result for every check of steps 1 to `step`, as runStepChecks gives). Each of
 * those steps is passed exactly when every one of its checks passed; later steps
 * keep what they had. The code passed its last run when every check passed and it
 * was not edited while they ran. */
export function afterRun(tutorial: Tutorial, state: LearnState, step: number, ranCode: string, results: readonly StepCheckResult[]): LearnState {
  stepOf(tutorial, step);
  const ran = new Set(results.map((r) => r.step));
  for (let s = 1; s <= step; s++) if (!ran.has(s)) throw internal(`a run of step ${step}'s checks gave no result for step ${s}`);
  if (results.some((r) => r.step > step)) throw internal(`a run of step ${step}'s checks gave a result for a later step`);
  const failed = new Set(results.filter((r) => r.status !== "passed").map((r) => r.step));
  const later = state.passed.filter((s) => s > step);
  const now: number[] = [];
  for (let s = 1; s <= step; s++) if (!failed.has(s)) now.push(s);
  return {
    ...state,
    passed: [...now, ...later],
    lastRunPassed: failed.size === 0 && ranCode === state.code,
  };
}

/** The lines of the reader's code that failed results name, each once, with the
 * first message about it, in the order they first come: what the editor marks. */
export function errorLines(results: readonly StepCheckResult[]): LineError[] {
  const lines = new Map<number, string>();
  for (const r of results) {
    if (r.status === "failed" && r.line !== null && !lines.has(r.line)) lines.set(r.line, r.message);
  }
  return [...lines].map(([line, message]) => ({ line, message }));
}
