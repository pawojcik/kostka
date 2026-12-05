// What the Learn tab keeps of a tutorial (src/ui/app/learn-state.ts): reading and
// writing it, a missing or corrupt value, which steps are locked, a step's starter
// code merged at its marker, Reset step, the state after a run of checks, and the
// lines the editor marks.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { StepCheckResult } from "../../src/ui/checks-client.ts";
import {
  afterRun, currentStep, edited, errorLines, freshState, learnKey, openStep, readState, resetStep, stepStatus, writeState,
  type KeyValueStore, type LearnState,
} from "../../src/ui/app/learn-state.ts";
import { stepMarker } from "../../src/extend/tutorial.ts";
import { TIMESTAMP_DIFF as T } from "../../src/extend/tutorials/timestamp-diff/tutorial.ts";

class MapStore implements KeyValueStore {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const broken: KeyValueStore = {
  getItem: () => { throw new Error("storage is off"); },
  setItem: () => { throw new Error("the quota is full"); },
};

const STARTER = `export default function install(kostka) {\n  // mine\n}\n\n${stepMarker(2)}\n`;
const state = (o: Partial<LearnState> = {}): LearnState => ({ ...freshState(STARTER), ...o });

const pass = (step: number, check = "c"): StepCheckResult => ({ check, step, status: "passed" });
const fail = (step: number, check = "c"): StepCheckResult => ({ check, step, status: "failed", message: "no", line: 3 });
const stopped = (step: number): StepCheckResult => ({ check: "c", step, status: "stopped", message: "stopped" });

describe("readState and writeState", () => {
  test("a written state reads back the same, under kostka.learn.<id>", () => {
    const store = new MapStore();
    const s = state({ code: "x", passed: [1], lastRunPassed: true, starts: [STARTER, "y"] });
    assert.equal(writeState(store, T, s), true);
    assert.deepEqual([...store.map.keys()], ["kostka.learn.timestamp-diff"]);
    assert.equal(learnKey(T), "kostka.learn.timestamp-diff");
    assert.deepEqual(readState(store, T), s);
  });

  test("a missing value is no state: the tutorial starts over", () => {
    assert.equal(readState(new MapStore(), T), null);
  });

  test("storage that throws reads as no state, and a write says it failed", () => {
    assert.equal(readState(broken, T), null);
    assert.equal(writeState(broken, T, state()), false);
  });

  const corrupt: [string, string][] = [
    ["not JSON", "{code:"],
    ["not an object", "42"],
    ["null", "null"],
    ["no code", JSON.stringify({ passed: [], lastRunPassed: false, starts: ["a"] })],
    ["code not a string", JSON.stringify({ code: 1, passed: [], lastRunPassed: false, starts: ["a"] })],
    ["no lastRunPassed", JSON.stringify({ code: "a", passed: [], starts: ["a"] })],
    ["lastRunPassed not a boolean", JSON.stringify({ code: "a", passed: [], lastRunPassed: "yes", starts: ["a"] })],
    ["no starts", JSON.stringify({ code: "a", passed: [], lastRunPassed: false })],
    ["empty starts", JSON.stringify({ code: "a", passed: [], lastRunPassed: false, starts: [] })],
    ["more starts than steps", JSON.stringify({ code: "a", passed: [], lastRunPassed: false, starts: ["a", "b", "c", "d"] })],
    ["a start not a string", JSON.stringify({ code: "a", passed: [], lastRunPassed: false, starts: ["a", 2] })],
    ["no passed", JSON.stringify({ code: "a", lastRunPassed: false, starts: ["a"] })],
    ["passed not an array", JSON.stringify({ code: "a", passed: 1, lastRunPassed: false, starts: ["a"] })],
    ["a passed step not opened", JSON.stringify({ code: "a", passed: [1, 2], lastRunPassed: false, starts: ["a"] })],
    ["a passed step 0", JSON.stringify({ code: "a", passed: [0], lastRunPassed: false, starts: ["a"] })],
    ["a passed step not whole", JSON.stringify({ code: "a", passed: [1.5], lastRunPassed: false, starts: ["a", "b"] })],
    ["a passed step a string", JSON.stringify({ code: "a", passed: ["1"], lastRunPassed: false, starts: ["a"] })],
    ["passed out of order", JSON.stringify({ code: "a", passed: [2, 1], lastRunPassed: false, starts: ["a", "b"] })],
    ["passed twice", JSON.stringify({ code: "a", passed: [1, 1], lastRunPassed: false, starts: ["a", "b"] })],
  ];
  for (const [what, raw] of corrupt) {
    test(`a corrupt value (${what}) is no state`, () => {
      const store = new MapStore();
      store.setItem(learnKey(T), raw);
      assert.equal(readState(store, T), null);
    });
  }

  test("the valid value the corrupt ones are made from reads back", () => {
    const store = new MapStore();
    store.setItem(learnKey(T), JSON.stringify({ code: "a", passed: [1, 2], lastRunPassed: false, starts: ["a", "b"] }));
    assert.deepEqual(readState(store, T), { code: "a", passed: [1, 2], lastRunPassed: false, starts: ["a", "b"] });
  });
});

describe("stepStatus", () => {
  test("a step is locked until every step before it passed", () => {
    assert.deepEqual([1, 2, 3].map((s) => stepStatus(T, [], s)), ["open", "locked", "locked"]);
    assert.deepEqual([1, 2, 3].map((s) => stepStatus(T, [1], s)), ["passed", "open", "locked"]);
    assert.deepEqual([1, 2, 3].map((s) => stepStatus(T, [1, 2], s)), ["passed", "passed", "open"]);
    assert.deepEqual([1, 2, 3].map((s) => stepStatus(T, [1, 2, 3], s)), ["passed", "passed", "passed"]);
  });

  test("a step that passed once is locked again when a step before it no longer passes", () => {
    assert.deepEqual([1, 2, 3].map((s) => stepStatus(T, [2, 3], s)), ["open", "locked", "locked"]);
    assert.deepEqual([1, 2, 3].map((s) => stepStatus(T, [1, 3], s)), ["passed", "open", "locked"]);
  });

  test("a step that does not exist is a RangeError", () => {
    assert.throws(() => stepStatus(T, [], 4), RangeError);
  });
});

describe("currentStep", () => {
  test("is the first opened step not passed", () => {
    assert.equal(currentStep(state()), 1);
    assert.equal(currentStep(state({ passed: [1], starts: ["a", "b"] })), 2);
    assert.equal(currentStep(state({ passed: [2], starts: ["a", "b"] })), 1);
  });

  test("is the last opened step when every opened step passed", () => {
    assert.equal(currentStep(state({ passed: [1], starts: ["a"] })), 1);
    assert.equal(currentStep(state({ passed: [1, 2, 3], starts: ["a", "b", "c"] })), 3);
  });
});

describe("openStep", () => {
  test("a step opened for the first time gets its starter at its marker, and starts with that code", () => {
    const s = openStep(T, state({ passed: [1], lastRunPassed: true }), 2);
    assert.ok(s.code.startsWith("export default function install(kostka) {\n  // mine\n}\n\n/** Whole months"), s.code);
    assert.ok(s.code.includes("function monthsBetween(start: number, end: number): number {"));
    assert.ok(!s.code.includes(stepMarker(2)));
    assert.deepEqual(s.starts, [STARTER, s.code]);
    assert.equal(s.lastRunPassed, false, "the code changed, so it has not passed its checks");
  });

  test("the starter goes at the end when the reader deleted the marker, and the reader's code stays", () => {
    const mine = "export default function install(kostka) {\n  // mine\n}\n";
    const s = openStep(T, state({ code: mine, passed: [1] }), 2);
    assert.ok(s.code.startsWith(`${mine}\n/** Whole months`), s.code);
  });

  test("a step with no starter starts with the code as it is", () => {
    const s0 = state({ code: "mine", passed: [1, 2], lastRunPassed: true, starts: ["a", "b"] });
    const s = openStep(T, s0, 3);
    assert.equal(s.code, "mine");
    assert.equal(s.lastRunPassed, true);
    assert.deepEqual(s.starts, ["a", "b", "mine"]);
  });

  test("a step opened before keeps the code as it is", () => {
    const s0 = state({ code: "mine", passed: [1], starts: ["a", "b"] });
    assert.equal(openStep(T, s0, 1), s0);
    assert.equal(openStep(T, s0, 2), s0);
  });

  test("a locked step can't be opened", () => {
    assert.throws(() => openStep(T, state(), 2), /locked/);
  });

  test("a step past the next one to open can't be opened", () => {
    assert.throws(() => openStep(T, state({ passed: [1], starts: ["a"] }), 3), /locked/);
    // step 3 is not locked (1 and 2 passed), but step 2 was never opened: a bug
    assert.throws(() => openStep(T, { code: "a", passed: [1, 2], lastRunPassed: false, starts: ["a"] }, 3), /before step 2/);
  });
});

describe("edited and resetStep", () => {
  test("editing the code makes it unchecked", () => {
    const s = edited(state({ lastRunPassed: true }), "new");
    assert.equal(s.code, "new");
    assert.equal(s.lastRunPassed, false);
  });

  test("the same code is no edit", () => {
    const s0 = state({ lastRunPassed: true });
    assert.equal(edited(s0, s0.code), s0);
  });

  test("Reset step puts back the code the step started with", () => {
    const s0 = state({ code: "mine", passed: [1], lastRunPassed: true, starts: ["start 1", "start 2"] });
    assert.equal(resetStep(s0, 2).code, "start 2");
    assert.equal(resetStep(s0, 2).lastRunPassed, false);
    assert.equal(resetStep(s0, 1).code, "start 1");
    assert.deepEqual(resetStep(s0, 1).passed, [1], "the steps passed stay");
  });

  test("a step never opened has no code to put back", () => {
    assert.throws(() => resetStep(state(), 2), /never opened/);
  });
});

describe("afterRun", () => {
  test("every check passing passes each step run, and the code passed its last run", () => {
    const s = afterRun(T, state({ passed: [1], starts: ["a", "b"] }), 2, STARTER, [pass(1), pass(1), pass(2)]);
    assert.deepEqual(s.passed, [1, 2]);
    assert.equal(s.lastRunPassed, true);
  });

  test("a failed check fails its step, and only its step", () => {
    const s = afterRun(T, state({ passed: [1], starts: ["a", "b"] }), 2, STARTER, [pass(1), fail(2)]);
    assert.deepEqual(s.passed, [1]);
    assert.equal(s.lastRunPassed, false);
    const t = afterRun(T, state({ passed: [1, 2], starts: ["a", "b"] }), 2, STARTER, [fail(1), pass(2)]);
    assert.deepEqual(t.passed, [2]);
  });

  test("a stopped check fails its step", () => {
    const s = afterRun(T, state(), 1, STARTER, [pass(1), stopped(1)]);
    assert.deepEqual(s.passed, []);
    assert.equal(s.lastRunPassed, false);
  });

  test("later steps keep what they had", () => {
    const s = afterRun(T, state({ passed: [1, 2, 3], starts: ["a", "b", "c"] }), 1, STARTER, [fail(1)]);
    assert.deepEqual(s.passed, [2, 3]);
    const t = afterRun(T, state({ passed: [3], starts: ["a", "b", "c"] }), 2, STARTER, [pass(1), pass(2)]);
    assert.deepEqual(t.passed, [1, 2, 3]);
  });

  test("code edited while the checks ran has not passed them", () => {
    const s = afterRun(T, state({ code: "edited" }), 1, STARTER, [pass(1)]);
    assert.deepEqual(s.passed, [1]);
    assert.equal(s.lastRunPassed, false);
  });

  test("a run with no result for a step it ran, or one for a later step, is a bug", () => {
    assert.throws(() => afterRun(T, state(), 2, STARTER, [pass(2)]), /no result for step 1/);
    assert.throws(() => afterRun(T, state(), 1, STARTER, [pass(1), pass(2)]), /later step/);
  });
});

describe("errorLines", () => {
  test("marks each line a failed result names once, with the first message, in order", () => {
    const at = (line: number | null, message: string): StepCheckResult => ({ check: "c", step: 1, status: "failed", message, line });
    assert.deepEqual(errorLines([at(4, "first"), pass(1), at(2, "two"), at(4, "again"), at(null, "no line"), stopped(1)]), [
      { line: 4, message: "first" },
      { line: 2, message: "two" },
    ]);
  });

  test("no failed result with a line marks nothing", () => {
    assert.deepEqual(errorLines([pass(1), stopped(1), { check: "c", step: 1, status: "failed", message: "m", line: null }]), []);
  });
});
