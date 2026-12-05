// The check worker: runs one request's checks of a tutorial step (checks-client.ts)
// on the reader's code, and answers each check's result as soon as it has run. The
// page starts a fresh one for every run and stops it when the run is over or the
// time limit runs out, so code that never ends can't hang the page, and nothing of
// a run is left behind for the next one.
//
// `answerChecks` does the work on the Database and the reference SQLite it is given
// (the tests give node:sqlite). In a browser, the worker gives it a fresh in-memory
// Database (sqlite-wasm `:memory:` for the catalog, a MemoryFileStore, every engine)
// and another in-memory sqlite-wasm for the reference.

import { openWasmSqlite } from "../catalog/wasm-sqlite.ts";
import { messageOf } from "../core/errors.ts";
import { Database } from "../api/database.ts";
import { MemoryFileStore } from "../storage/file-store.ts";
import { ENGINES } from "../engines/index.ts";
import type { CheckEnv } from "../extend/checks.ts";
import { runChecks } from "../extend/run-checks.ts";
import { TUTORIALS } from "../extend/tutorials/index.ts";
import { isCheckRequest, type CheckMessage } from "./checks-client.ts";

/** Runs the checks `request` asks for on `env`, posting each result, then `done`; or
 * `error` when the request is not one the worker can run. An error of the checks
 * themselves (a bug in kostka or the tutorial) is posted as `error` too, so the page
 * says it rather than waiting for the limit. */
export async function answerChecks(request: unknown, env: CheckEnv, post: (message: CheckMessage) => void): Promise<void> {
  if (!isCheckRequest(request)) return post({ kind: "error", message: `the check worker got ${JSON.stringify(request)}, not a request for checks` });
  const tutorial = TUTORIALS.find((t) => t.id === request.tutorial);
  if (!tutorial) return post({ kind: "error", message: `there is no tutorial ${request.tutorial}` });
  try {
    await runChecks(tutorial, request.step, request.code, env, (result) => post({ kind: "result", result }));
  } catch (e) {
    return post({ kind: "error", message: messageOf(e) });
  }
  post({ kind: "done" });
}

/** A fresh in-memory Database with every engine, and a reference SQLite. */
async function freshEnv(): Promise<CheckEnv> {
  const db = new Database(await openWasmSqlite(":memory:", false), new MemoryFileStore(), ENGINES);
  return { db, reference: await openWasmSqlite(":memory:", false) };
}

// Only in a worker: the tests import this module for answerChecks, and Node has no
// `self`. A worker answers one request: the page starts a fresh one for each run.
if (typeof self !== "undefined") {
  self.onmessage = async ({ data }: MessageEvent) => {
    let env: CheckEnv;
    try {
      env = await freshEnv();
    } catch (e) {
      return self.postMessage({ kind: "error", message: `the database for the checks failed to open: ${messageOf(e)}` } satisfies CheckMessage);
    }
    await answerChecks(data, env, (message) => self.postMessage(message));
  };
}
