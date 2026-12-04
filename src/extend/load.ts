// The loader: an extension's TypeScript source to a module. It is infrastructure: it
// strips the types with sucrase (`transforms: ["typescript"]`, which keeps every line
// where it was) and imports the JavaScript from a `data:text/javascript` URL. The same
// path runs in Node (the tests) and in the browser (the workbench's workers); real IO
// (a file on disk) could replace it.
//
// The module gets a `//# sourceURL` comment with a name of its own, so a stack trace
// through its code names that file and the line in the reader's source: `lineOf`
// reads it from an error. Each load gets a new name, so the same source loaded twice is
// two modules, not one the runtime has cached.

import { transform } from "sucrase";
import { ExtensionError } from "../core/errors.ts";

/** The longest source an extension may have, in bytes of UTF-8. */
export const MAX_SOURCE_BYTES = 64 * 1024;

/** A loaded extension's module, and how to find its lines in an error's stack. */
export interface LoadedModule {
  /** The module's exports. */
  readonly exports: Readonly<Record<string, unknown>>;
  /** The line of the extension's source an error was thrown at (its innermost frame
   * in the extension), or null when its stack does not go through the extension. */
  lineOf(error: unknown): number | null;
}

/** How many modules were loaded: each load's file name has its number. */
let loads = 0;

/** Strips the types from `source` and imports it. Throws an ExtensionError when the
 * source is too long, does not parse, or fails as it runs its top-level code. */
export async function loadModule(source: string, name: string): Promise<LoadedModule> {
  const bytes = new TextEncoder().encode(source).length;
  if (bytes > MAX_SOURCE_BYTES) {
    throw new ExtensionError(`${name} is ${bytes} bytes long, more than the ${MAX_SOURCE_BYTES} an extension may have: make it shorter`);
  }
  const code = strip(source, name);
  loads++;
  const file = `extension-${loads}/${name.replace(/[^\w-]/g, "_")}.ts`;
  const lineOf = (error: unknown) => lineIn(error, file);
  const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(`${code}\n//# sourceURL=${file}\n`)}`;
  let exports: Record<string, unknown>;
  try {
    exports = await import(url);
  } catch (e) {
    const line = lineOf(e);
    throw new ExtensionError(`${name} could not be loaded${line === null ? "" : ` (line ${line})`}: ${messageOf(e)}`, { cause: e, line });
  }
  return { exports, lineOf };
}

/** The JavaScript of `source`, its types stripped, on the same lines. */
function strip(source: string, name: string): string {
  try {
    return transform(source, { transforms: ["typescript"] }).code;
  } catch (e) {
    const loc = locOf(e);
    if (!loc) throw new ExtensionError(`${name} does not parse: ${messageOf(e)}`, { cause: e });
    // sucrase ends its message with " (line:column)"; say it in words instead
    const message = messageOf(e).replace(/\s*\(\d+:\d+\)$/, "");
    throw new ExtensionError(`${name} does not parse: line ${loc.line}, column ${loc.column}: ${message}`, { cause: e, ...loc });
  }
}

/** The `{line, column}` sucrase puts on a syntax error, checked. */
function locOf(e: unknown): { line: number; column: number } | null {
  if (!(e instanceof Error) || !("loc" in e)) return null;
  const loc: unknown = e.loc;
  if (typeof loc !== "object" || loc === null || !("line" in loc) || !("column" in loc)) return null;
  const { line, column } = loc;
  return typeof line === "number" && typeof column === "number" ? { line, column } : null;
}

/** The line of `file` in the innermost frame of `error`'s stack that is in it. */
function lineIn(error: unknown, file: string): number | null {
  if (!(error instanceof Error) || typeof error.stack !== "string") return null;
  const at = error.stack.indexOf(`${file}:`);
  if (at < 0) return null;
  const m = /^:(\d+)/.exec(error.stack.slice(at + file.length));
  return m ? Number(m[1]) : null;
}

/** An error's message, or what was thrown, as text. */
export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
