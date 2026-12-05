// Running a tutorial step's checks on the reader's code: `runChecks(tutorial, step,
// source, env)` loads the tutorial's tables, installs the source, runs the step's
// checks and every earlier step's, one after another, and uninstalls the source at
// the end, whatever happened. It reports each check as passed or failed with a
// message, and tells its caller each result as soon as it is known (`onResult`).
// It is apart from checks.ts because it imports the loader: the check worker and the
// tests import it, and the workbench's page does not.

import { ExtensionError, internal, messageOf } from "../core/errors.ts";
import { lookupFunction } from "../core/functions/index.ts";
import { cutMessage, loadTables, type Check, type CheckContext, type CheckEnv, type CheckResult } from "./checks.ts";
import { installExtension, type Extension } from "./extension.ts";
import { stepOf, type Tutorial } from "./tutorial.ts";


/** Installs `source` and runs the checks of step `step` (from 1) of `tutorial`, and
 * of every step before it, in order. One check failing doesn't stop the others; a
 * failed install fails every check with its error. When it returns, nothing of the
 * source is installed. `onResult` is told each result as soon as it is known, in
 * the same order (the check worker sends each one to the page at once, so the
 * results that came before a check that never ends are not lost). */
export async function runChecks(
  tutorial: Tutorial, step: number, source: string, env: CheckEnv, onResult: (result: CheckResult) => void = () => {},
): Promise<CheckResult[]> {
  stepOf(tutorial, step);
  const checks = tutorial.steps.slice(0, step).flatMap((s, i) => s.checks.map((check) => ({ check, step: i + 1 })));
  await loadTables(tutorial.tables, env);
  let extension: Extension;
  try {
    extension = await installExtension(source, tutorial.id);
  } catch (e) {
    const results = checks.map(({ check, step }) => failed(check, step, e));
    results.forEach((r) => onResult(r));
    return results;
  }
  const ctx: CheckContext = {
    db: env.db,
    reference: env.reference,
    query: (sql, engine) => env.db.query(sql, engine === undefined ? {} : { engine }),
  };
  const results: CheckResult[] = [];
  try {
    for (const { check, step } of checks) {
      let result: CheckResult;
      try {
        await check.run(ctx);
        result = { check: check.name, step, status: "passed" };
      } catch (e) {
        result = failed(check, step, e);
      }
      results.push(result);
      onResult(result);
    }
  } finally {
    extension.uninstall();
    const left = extension.functions.filter((f) => lookupFunction(f) !== undefined);
    if (left.length) throw internal(`the checks of ${tutorial.id} left ${left.join(", ")} registered`);
  }
  if (results.length !== checks.length) throw internal(`${results.length} results for ${checks.length} checks`);
  return results;
}

/** A failed result, with the line of the reader's code an ExtensionError names (both
 * engines pass one through as it is). */
function failed(check: Check, step: number, e: unknown): CheckResult {
  const line = e instanceof ExtensionError ? e.line : null;
  return { check: check.name, step, status: "failed", message: cutMessage(messageOf(e)), line };
}

