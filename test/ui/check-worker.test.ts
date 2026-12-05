// The check worker's side, in Node (node:sqlite for the Database and the reference):
// answerChecks posts each check's result as it runs, then done; it posts an error for
// a request it can't run. And both sides together: runStepChecks with a worker that
// passes each message to answerChecks gets the same results.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { openNodeSqlite } from "../../src/catalog/node-sqlite.ts";
import { loadTables, type CheckEnv } from "../../src/extend/checks.ts";
import { stepOf } from "../../src/extend/tutorial.ts";
import { TIMESTAMP_DIFF as T } from "../../src/extend/tutorials/timestamp-diff/tutorial.ts";
import { openDatabase } from "../../src/node.ts";
import { answerChecks } from "../../src/ui/check-worker.ts";
import { runStepChecks, type CheckListener, type CheckMessage, type CheckRequest, type CheckWorker } from "../../src/ui/checks-client.ts";

const SOLUTION_1 = readFileSync(new URL("../../src/extend/tutorials/timestamp-diff/solution-1.ts", import.meta.url), "utf8");
const STEP_1 = stepOf(T, 1);
const env = (): CheckEnv => ({ db: openDatabase(), reference: openNodeSqlite() });

async function answers(request: unknown): Promise<CheckMessage[]> {
  const posted: CheckMessage[] = [];
  await answerChecks(request, env(), (m) => posted.push(m));
  return posted;
}

describe("answerChecks", () => {
  test("posts each check's result in order, then done", async () => {
    const posted = await answers({ tutorial: T.id, step: 1, code: SOLUTION_1 });
    const names = STEP_1.checks.map((c) => c.name);
    assert.deepEqual(posted, [...names.map((check) => ({ kind: "result", result: { check, step: 1, status: "passed" } })), { kind: "done" }]);
  });

  test("failed checks are results too", async () => {
    const posted = await answers({ tutorial: T.id, step: 1, code: "export default function install() {}" });
    assert.equal(posted.length, STEP_1.checks.length + 1);
    assert.ok(posted.some((m) => m.kind === "result" && m.result.status === "failed"));
    assert.deepEqual(posted.at(-1), { kind: "done" });
  });

  test("a request it can't run is an error, with no results", async () => {
    const cases: [unknown, RegExp][] = [
      [{ tutorial: T.id, step: 1 }, /^the check worker got \{"tutorial":"timestamp-diff","step":1\}, not a request for checks$/],
      [{ tutorial: "nope", step: 1, code: "" }, /^there is no tutorial nope$/],
      [{ tutorial: T.id, step: 4, code: "" }, /has steps 1 to 3, not 4/],
    ];
    for (const [request, message] of cases) {
      const posted = await answers(request);
      assert.equal(posted.length, 1, JSON.stringify(request));
      const [m] = posted;
      assert.ok(m?.kind === "error" && message.test(m.message), JSON.stringify(m));
    }
  });

  test("checks that can't run (the tables are there already: the env is not fresh) are an error, after no results", async () => {
    const e = env();
    await loadTables(T.tables, e);
    const posted: CheckMessage[] = [];
    await answerChecks({ tutorial: T.id, step: 1, code: SOLUTION_1 }, e, (m) => posted.push(m));
    assert.equal(posted.length, 1);
    assert.ok(posted[0]?.kind === "error" && /already exists/.test(posted[0].message), JSON.stringify(posted));
  });
});

test("runStepChecks over a worker that runs answerChecks gets every check's result", async () => {
  let terminated = 0;
  const startWorker = (listener: CheckListener): CheckWorker => ({
    postMessage: (request: CheckRequest) => void answerChecks(request, env(), (data) => listener.message(data)),
    terminate: () => void terminated++,
  });
  const results = await runStepChecks(T, 1, SOLUTION_1, { startWorker, setTimer: () => () => {} });
  assert.deepEqual(results.map((r) => r.status), STEP_1.checks.map(() => "passed"));
  assert.equal(terminated, 1);
});
