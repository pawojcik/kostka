// Checks: how a tutorial says whether the reader's code meets a step. A check is a
// named test that runs queries on a fresh Database with the reader's extension
// installed, and throws a CheckFailure when what came back is wrong.
// `runChecks(tutorial, step, source, env)` loads the tutorial's tables, installs the
// source, runs the step's checks and every earlier step's, one after another, and
// uninstalls the source at the end, whatever happened. It reports each check as passed
// or failed with a message, and tells its caller each result as soon as it is known
// (`onResult`).
//
// The caller gives the Database (fresh, in memory, with no tables) and the reference
// SQLite, through the catalog's SqlDb interface, so the same code runs in Node (the
// tests, with node:sqlite) and in the browser's check worker (with sqlite-wasm):
// nothing here opens either. A check that needs the expected answer of a query asks
// SQLite for it, on the same tables.
//
// Limits on what a run says: a failure about rows shows at most MAX_SHOWN_ROWS of the
// rows that differ, and every message is cut at MAX_MESSAGE_BYTES.

import type { Database, QueryResult } from "../api/database.ts";
import type { SqlDb, SqlValue } from "../catalog/sqlite.ts";
import { ExtensionError, internal } from "../core/errors.ts";
import { lookupFunction } from "../core/functions/index.ts";
import type { ColumnType, Value } from "../core/types.ts";
import { installExtension, type Extension } from "./extension.ts";
import { messageOf } from "./load.ts";
import { stepOf, type Tutorial } from "./tutorial.ts";

/** The most differing rows a failure about rows shows. */
export const MAX_SHOWN_ROWS = 10;
/** The longest message a check's result has, in bytes of UTF-8. */
export const MAX_MESSAGE_BYTES = 2048;

/** What a check is given. */
export interface CheckContext {
  /** Fresh, in memory, with the tutorial's tables loaded and the code installed. */
  readonly db: Database;
  /** SQLite with the same tables, for the expected answer of a query. Timestamps are
   * microseconds and dates days since 1970-01-01, as integers; bools are 0 and 1. */
  readonly reference: SqlDb;
  /** Runs `sql` on the Database, on `engine` (default: the Database's first). */
  query(sql: string, engine?: string): Promise<QueryResult>;
}

/** One check of a step. */
export interface Check {
  /** What it shows: "hours between two timestamps". */
  readonly name: string;
  /** Throws a CheckFailure when the code does not meet it. Anything else it throws
   * fails it too, with that error's message. */
  run(ctx: CheckContext): Promise<void>;
}

/** A check found the code wrong: the message says what was run, what was expected
 * and what came back. */
export class CheckFailure extends Error {
  override name = "CheckFailure";
}

/** A table every check of a tutorial can query, loaded before the code is installed. */
export interface CheckTable {
  readonly name: string;
  readonly columns: readonly (readonly [string, ColumnType])[];
  readonly rows: readonly (readonly Value[])[];
  /** Rows per data file (default: the Database's). */
  readonly fileRows?: number;
}

/** How one check went. `step` is the step the check belongs to. */
export type CheckResult =
  | { readonly check: string; readonly step: number; readonly status: "passed" }
  | {
    readonly check: string; readonly step: number; readonly status: "failed";
    readonly message: string;
    /** The line of the reader's code at fault, when the error names one. */
    readonly line: number | null;
  };

/** The Database and the reference SQLite a run of the checks uses: fresh, with no
 * tables. */
export interface CheckEnv {
  readonly db: Database;
  readonly reference: SqlDb;
}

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

/** `message`, cut to at most MAX_MESSAGE_BYTES of UTF-8, saying so when it is. */
export function cutMessage(message: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(message).length <= MAX_MESSAGE_BYTES) return message;
  const tail = " … (cut at 2 KB)";
  let budget = MAX_MESSAGE_BYTES - encoder.encode(tail).length;
  let out = "";
  for (const ch of message) {
    budget -= encoder.encode(ch).length;
    if (budget < 0) break;
    out += ch;
  }
  return out + tail;
}

/** Throws a CheckFailure when `got` and `want` differ, row by row in order, showing at
 * most MAX_SHOWN_ROWS of the rows that differ. `what` says what was run. */
export function expectRows(what: string, got: readonly (readonly Value[])[], want: readonly (readonly Value[])[]): void {
  const n = Math.max(got.length, want.length);
  const differ: string[] = [];
  for (let i = 0; i < n; i++) {
    const g = got[i], w = want[i];
    if (g && w && sameRow(g, w)) continue;
    differ.push(`  row ${i + 1}: expected ${w ? showRow(w) : "no row"}, got ${g ? showRow(g) : "no row"}`);
  }
  if (!differ.length) return;
  const shown = differ.slice(0, MAX_SHOWN_ROWS);
  const more = differ.length - shown.length;
  const counts = got.length === want.length ? `${differ.length} of ${n} rows differ` : `${got.length} rows, expected ${want.length}`;
  throw new CheckFailure(`${what}\n${counts}:\n${shown.join("\n")}${more ? `\n  … and ${more} more` : ""}`);
}

const sameRow = (a: readonly Value[], b: readonly Value[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const showRow = (r: readonly Value[]) => `(${r.map((v) => JSON.stringify(v)).join(", ")})`;

/** The rows SQLite gives for `sql`, as arrays in column order. Give every column a
 * name of its own that is not a number: the row is an object, so two columns of one
 * name are one, and a name like "1" comes first. */
export function referenceRows(reference: SqlDb, sql: string): Value[][] {
  return reference.all(sql).map((r) => Object.values(r).map(toValue));
}

function toValue(v: SqlValue): Value {
  if (v instanceof Uint8Array) throw internal("the reference SQLite gave a blob; the checks' tables have none");
  return v;
}

/** Creates each table in the Database and in the reference SQLite, as runChecks does
 * first. A table that exists already fails (the env must be fresh). */
export async function loadTables(tables: readonly CheckTable[], { db, reference }: CheckEnv): Promise<void> {
  const fileRows = db.fileRows;
  for (const t of tables) {
    db.fileRows = t.fileRows ?? fileRows;
    await db.createTable(t.name, t.columns);
    if (t.rows.length) await db.append(t.name, t.rows);
    reference.exec(`create table ${t.name} (${t.columns.map(([c, type]) => `${c} ${SQLITE_TYPES[type]}`).join(", ")})`);
    const insert = `insert into ${t.name} values (${t.columns.map(() => "?").join(", ")})`;
    for (const r of t.rows) reference.run(insert, r.map((v) => (typeof v === "boolean" ? Number(v) : v)));
  }
  db.fileRows = fileRows;
}

/** The SQLite type of each column type. A number reaches SQLite as a double; a column
 * of INTEGER keeps a whole one as an integer, so that `/` divides integers and rounds
 * toward zero, as kostka's int division does. */
const SQLITE_TYPES: Readonly<Record<ColumnType, string>> = {
  int: "integer", date: "integer", timestamp: "integer", bool: "integer", float: "real", string: "text",
};
