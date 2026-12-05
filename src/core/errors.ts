// The error hierarchy. Every error kostka raises on purpose is a KostkaError; anything
// else is a bug.
//
//   KostkaError
//     CatalogError          the set of tables: TableExistsError, TableNotFoundError
//     SchemaError           a bad table definition, row or CSV value on load
//     SqlError              a query that cannot run: ParseError (syntax), AnalysisError
//                           (unknown names, type errors, misplaced aggregates)
//     UnknownEngineError    a query named an engine there is none of
//     ExtensionError        an extension that could not be installed, or one of its
//                           functions that failed in a query (extend/)
//     ExecutionError        runtime errors: division by zero, bad casts, int overflow
//       CommitConflictError an append or replace kept losing races with other writers
//       OutOfMemoryError    a simulated node could not fit a hash table or groups
//       OutOfDiskError      a simulated node's disk could not take a block or file

export class KostkaError extends Error {
  override name = "KostkaError";
}

export class CatalogError extends KostkaError {
  override name = "CatalogError";
}
export class TableExistsError extends CatalogError {
  override name = "TableExistsError";
}
export class TableNotFoundError extends CatalogError {
  override name = "TableNotFoundError";
}

export class SchemaError extends KostkaError {
  override name = "SchemaError";
}

/** Where in the SQL text an error is: [start, end) character offsets. */
export type Span = readonly [start: number, end: number];

/** An error in a query's text. `span`, when known, is the part of the SQL at fault. */
export class SqlError extends KostkaError {
  override name = "SqlError";
  readonly span: Span | null;
  constructor(message: string, span: Span | null = null) {
    super(message);
    this.span = span;
  }
}
export class ParseError extends SqlError {
  override name = "ParseError";
}
export class AnalysisError extends SqlError {
  override name = "AnalysisError";
}

export class UnknownEngineError extends KostkaError {
  override name = "UnknownEngineError";
}

/** An extension (extend/) that could not be installed: its code is too long, does not
 * parse, has no `install`, or `install` failed or registered a name that exists. Also
 * one of its functions failing in a query with an error that is not a KostkaError:
 * the message names the function and the extension's line. */
export class ExtensionError extends KostkaError {
  override name = "ExtensionError";
  /** The line (and column) of the extension's source at fault, when known, so an
   * editor can mark it. */
  readonly line: number | null;
  readonly column: number | null;
  constructor(message: string, options: ErrorOptions & { line?: number | null; column?: number | null } = {}) {
    super(message, options);
    this.line = options.line ?? null;
    this.column = options.column ?? null;
  }
}

export class ExecutionError extends KostkaError {
  override name = "ExecutionError";
}
export class CommitConflictError extends ExecutionError {
  override name = "CommitConflictError";
}
export class OutOfMemoryError extends ExecutionError {
  override name = "OutOfMemoryError";
}

/** A simulated node's disk could not take what an engine put there (a spill, a file). */
export class OutOfDiskError extends ExecutionError {
  override name = "OutOfDiskError";
}

/** An error's message, or what was thrown (which need not be an Error), as text. */
export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** An internal error: a broken invariant, never the user's fault. */
export function internal(message: string): ExecutionError {
  return new ExecutionError(`internal error: ${message}`);
}
