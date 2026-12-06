// The page's side of a run of checks, with a fake check worker and a fake clock:
// runStepChecks reports the worker's results, stops every check without one once the
// clock passes the limit, and terminates the worker in every case; it reports a
// worker that fails, and rejects one that answers out of order. The messages' type
// guards, and the checks a step's run answers.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Check, CheckResult } from "../../src/extend/checks.ts";
import type { Tutorial } from "../../src/extend/tutorial.ts";
import {
  CHECK_LIMIT_MS, STOPPED_MESSAGE, browserRunner, checksOf, isCheckMessage, isCheckRequest, runStepChecks, type CheckRequest, type CheckRunner,
  type CheckListener, type CheckWorker, type StepCheckResult,
} from "../../src/ui/checks-client.ts";

const check = (name: string): Check => ({ name, run: async () => {} });

/** Step 1 has checks a and b, step 2 has c. */
const TUTORIAL: Tutorial = {
  id: "unit", title: "Unit", summary: "", starter: "starter.ts", tables: [], exampleTables: [],
  steps: [[check("a"), check("b")], [check("c")]].map((checks, i) => ({
    title: `step ${i + 1}`, instructions: "", api: [], starter: null, solution: `solution-${i + 1}.ts`, checks, example: "select 1",
  })),
};

class FakeWorker implements CheckWorker {
  listener: CheckListener | null = null;
  readonly requests: CheckRequest[] = [];
  terminated = 0;
  postMessage(request: CheckRequest): void {
    this.requests.push(request);
  }
  terminate(): void {
    this.terminated++;
  }
  /** The worker answers `data`. */
  send(data: unknown): void {
    assert.ok(this.listener, "the page listens");
    this.listener.message(data);
  }
  /** The worker fails, as a browser says it. */
  fail(message: string | null): void {
    assert.ok(this.listener, "the page listens");
    this.listener.error(message);
  }
}

/** A clock that moves only when the test says, firing the timers that are due. */
class FakeClock {
  nowMs = 0;
  private timers: { atMs: number; fn: () => void; cancelled: boolean }[] = [];
  set = (fn: () => void, ms: number): (() => void) => {
    const timer = { atMs: this.nowMs + ms, fn, cancelled: false };
    this.timers.push(timer);
    return () => void (timer.cancelled = true);
  };
  advance(ms: number): void {
    this.nowMs += ms;
    const due = this.timers.filter((t) => !t.cancelled && t.atMs <= this.nowMs);
    this.timers = this.timers.filter((t) => !due.includes(t));
    for (const t of due) t.fn();
  }
  pending(): number {
    return this.timers.filter((t) => !t.cancelled).length;
  }
}

function setup() {
  const worker = new FakeWorker();
  const clock = new FakeClock();
  let started = 0;
  const runner: CheckRunner = { startWorker: (listener) => (started++, worker.listener = listener, worker), setTimer: clock.set };
  return { worker, clock, runner, started: () => started };
}

/** Whether `p` has settled, after the microtasks queued so far. */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  p.then(() => (done = true), () => (done = true));
  await new Promise((r) => setImmediate(r));
  return done;
}

const passed = (check: string, step: number): CheckResult => ({ check, step, status: "passed" });
const stopped = (check: string, step: number): StepCheckResult => ({ check, step, status: "stopped", message: STOPPED_MESSAGE });

describe("runStepChecks", () => {
  test("a worker that never answers: every check is stopped once the clock passes the limit, and the worker terminated", async () => {
    const { worker, clock, runner, started } = setup();
    const run = runStepChecks(TUTORIAL, 2, "code", runner);
    assert.equal(started(), 1);
    assert.deepEqual(worker.requests, [{ tutorial: "unit", step: 2, code: "code" }]);
    clock.advance(CHECK_LIMIT_MS - 1);
    assert.equal(await settled(run), false, "still running just before the limit");
    assert.equal(worker.terminated, 0);
    clock.advance(1);
    assert.deepEqual(await run, [stopped("a", 1), stopped("b", 1), stopped("c", 2)]);
    assert.equal(worker.terminated, 1);
    assert.match(STOPPED_MESSAGE, /^stopped: the checks took longer than 20 s; look for a loop that never ends$/);
  });

  test("a worker that answers in time: its results, the worker terminated and the timer cancelled", async () => {
    const { worker, clock, runner } = setup();
    const run = runStepChecks(TUTORIAL, 2, "code", runner);
    const failed: CheckResult = { check: "b", step: 1, status: "failed", message: "expected 1, got 2", line: 4 };
    worker.send({ kind: "result", result: passed("a", 1) });
    clock.advance(CHECK_LIMIT_MS - 1);
    worker.send({ kind: "result", result: failed });
    worker.send({ kind: "result", result: passed("c", 2) });
    assert.equal(await settled(run), false, "not over before the worker is done");
    worker.send({ kind: "done" });
    assert.deepEqual(await run, [passed("a", 1), failed, passed("c", 2)]);
    assert.equal(worker.terminated, 1);
    assert.equal(clock.pending(), 0, "the timer is cancelled");
    clock.advance(CHECK_LIMIT_MS);
    assert.equal(worker.terminated, 1, "nothing more happens at the limit");
  });

  test("a worker that answers some checks and then hangs: those keep their results, the rest are stopped", async () => {
    const { worker, clock, runner } = setup();
    const run = runStepChecks(TUTORIAL, 2, "code", runner);
    worker.send({ kind: "result", result: passed("a", 1) });
    clock.advance(CHECK_LIMIT_MS);
    assert.deepEqual(await run, [passed("a", 1), stopped("b", 1), stopped("c", 2)]);
    assert.equal(worker.terminated, 1);
    worker.send({ kind: "result", result: passed("b", 1) });
    worker.send({ kind: "done" });
    assert.deepEqual(await run, [passed("a", 1), stopped("b", 1), stopped("c", 2)], "a late answer changes nothing");
    assert.equal(worker.terminated, 1);
  });

  test("a step's run asks only for that step's checks and the earlier ones", async () => {
    const { worker, runner } = setup();
    const run = runStepChecks(TUTORIAL, 1, "code", runner);
    worker.send({ kind: "result", result: passed("a", 1) });
    worker.send({ kind: "result", result: passed("b", 1) });
    worker.send({ kind: "done" });
    assert.deepEqual(await run, [passed("a", 1), passed("b", 1)]);
  });

  test("a worker that says the checks could not run: the checks without a result fail with its message", async () => {
    const { worker, clock, runner } = setup();
    const run = runStepChecks(TUTORIAL, 2, "code", runner);
    worker.send({ kind: "result", result: passed("a", 1) });
    worker.send({ kind: "error", message: "the database failed to open" });
    const message = "the checks could not run: the database failed to open";
    assert.deepEqual(await run, [
      passed("a", 1), { check: "b", step: 1, status: "failed", message, line: null }, { check: "c", step: 2, status: "failed", message, line: null },
    ]);
    assert.equal(worker.terminated, 1);
    assert.equal(clock.pending(), 0);
  });

  test("a worker that fails to start or throws: every check fails, saying so", async () => {
    const { worker, clock, runner } = setup();
    const run = runStepChecks(TUTORIAL, 1, "code", runner);
    worker.fail("404");
    const results = await run;
    assert.deepEqual(results.map((r) => r.status), ["failed", "failed"]);
    for (const r of results) assert.ok(r.status === "failed" && /^the checks could not run: the check worker failed: 404; reload the page/.test(r.message));
    assert.equal(worker.terminated, 1);
    assert.equal(clock.pending(), 0);
    // without a message from the browser
    const other = setup();
    const unsaid = runStepChecks(TUTORIAL, 1, "code", other.runner);
    other.worker.fail(null);
    for (const r of await unsaid) assert.ok(r.status === "failed" && /^the checks could not run: the check worker failed; reload the page and try again$/.test(r.message));
  });

  test("a worker that answers out of order, too much, too little or not a message is a bug: the run rejects", async () => {
    const cases: [string, unknown[]][] = [
      ["out of order", [{ kind: "result", result: passed("b", 1) }]],
      ["another step", [{ kind: "result", result: passed("a", 2) }]],
      ["too much", [{ kind: "result", result: passed("a", 1) }, { kind: "result", result: passed("b", 1) }, { kind: "result", result: passed("a", 1) }]],
      ["done too soon", [{ kind: "result", result: passed("a", 1) }, { kind: "done" }]],
      ["not a message", [{ kind: "result", result: { check: "a", step: 1, status: "maybe" } }]],
    ];
    for (const [what, messages] of cases) {
      const { worker, clock, runner } = setup();
      const run = runStepChecks(TUTORIAL, 1, "code", runner);
      for (const m of messages) worker.send(m);
      clock.advance(CHECK_LIMIT_MS); // so a run that took the wrong answer ends instead of hanging
      await assert.rejects(run, /internal error: the check worker/, what);
      assert.equal(worker.terminated, 1, what);
      assert.equal(clock.pending(), 0, what);
    }
  });

  test("a step that does not exist is a RangeError, and starts no worker", () => {
    const { runner, started } = setup();
    assert.throws(() => runStepChecks(TUTORIAL, 3, "code", runner), RangeError);
    assert.throws(() => runStepChecks(TUTORIAL, 0, "code", runner), RangeError);
    assert.equal(started(), 0);
  });
});

test("checksOf lists a step's checks after every earlier step's", () => {
  assert.deepEqual(checksOf(TUTORIAL, 1), [{ check: "a", step: 1 }, { check: "b", step: 1 }]);
  assert.deepEqual(checksOf(TUTORIAL, 2), [{ check: "a", step: 1 }, { check: "b", step: 1 }, { check: "c", step: 2 }]);
});

test("the type guards take the messages and refuse anything else", () => {
  assert.ok(isCheckMessage({ kind: "done" }));
  assert.ok(isCheckMessage({ kind: "error", message: "x" }));
  assert.ok(isCheckMessage({ kind: "result", result: passed("a", 1) }));
  assert.ok(isCheckMessage({ kind: "result", result: { check: "a", step: 1, status: "failed", message: "m", line: null } }));
  assert.ok(isCheckMessage({ kind: "result", result: { check: "a", step: 1, status: "failed", message: "m", line: 3 } }));
  for (const bad of [
    null, "done", {}, { kind: "other" }, { kind: "error" }, { kind: "error", message: 1 }, { kind: "result" },
    { kind: "result", result: null }, { kind: "result", result: { check: "a", step: "1", status: "passed" } },
    { kind: "result", result: { step: 1, status: "passed" } }, { kind: "result", result: { check: "a", status: "passed" } },
    { kind: "result", result: { check: "a", step: 1 } }, { kind: "result", result: { check: "a", step: 1, status: "failed", line: null } },
    { kind: "result", result: { check: "a", step: 1, status: "failed", message: "m" } },
    { kind: "result", result: { check: "a", step: 1, status: "failed", message: "m", line: "3" } },
  ]) assert.equal(isCheckMessage(bad), false, JSON.stringify(bad));
  assert.ok(isCheckRequest({ tutorial: "t", step: 1, code: "" }));
  for (const bad of [null, 1, {}, { tutorial: 1, step: 1, code: "" }, { tutorial: "t", step: "1", code: "" }, { tutorial: "t", step: 1 }, { step: 1, code: "" }]) {
    assert.equal(isCheckRequest(bad), false, JSON.stringify(bad));
  }
});

test("the browser's timer fires after its time, and not once cancelled (its worker runs only in a browser)", async () => {
  const { setTimer } = browserRunner();
  const fired: string[] = [];
  setTimer(() => fired.push("kept"), 5);
  const cancel = setTimer(() => fired.push("cancelled"), 5);
  cancel();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(fired, ["kept"]);
});
