---
id: 01-extension-api
status: in-progress
depends_on: []
origin: planned
---

# 01: The extension API, its scope and the loader

## Goal

TypeScript source whose default export is `install(kostka)` can be installed into
the running process and uninstalled again. Its functions work in queries on both
engines while it is installed, and are gone afterwards. Serves G1.

## Context

- Read the spec (`work/extend-kostka/spec.md`): Design, "Where it sits", "The
  extension API and its scope", and Failures and limits (code size, syntax errors,
  an extension's function failing mid-query).
- Start from `src/core/functions/registry.ts` (`register`, `lookupFunction`,
  `allFunctions`, `overloads`, `strict`) and `src/core/errors.ts` (add
  `ExtensionError`, a `KostkaError`).
- New: `src/extend/api.ts` (`createApi(scope)`, the frozen `kostka` object with
  `functions`, `errors`, `time` and `docs`), `src/extend/extension.ts`
  (`installExtension(source, name)` returning an `Extension` with `uninstall()`, and
  the scope that records what one install registered), `src/extend/load.ts` (sucrase
  with `transforms: ["typescript"]`, then `import()` of a `data:text/javascript`
  URL).
- Add the dependency `sucrase`, pinned (approved in the spec, Compatibility).
- `register` keeps replacing a built-in silently. Only the scope's register refuses a
  name that exists. `unregister(name)` is new, and only a scope calls it, for a name
  it registered (an assertion).
- The wrapper around an extension function's evaluator: a `KostkaError` passes
  through; anything else becomes an `ExtensionError` naming the function and the
  extension's line, where the stack gives it.
- `test/architecture.test.ts`: `extend/` sits after `api/` and before `ui/`. Add a
  test that no file outside `src/extend/`, `src/ui/` and `test/` imports
  `src/extend/`, and that the shared layers' rule (no engine imports) also covers
  `extend`.
- `tools/ci.ts`: put `test/extend/` in a group of `TEST_GROUPS`.
- `README.md`: a new section "Extending kostka (`extend/`)" on the API, the scope,
  the loader and the onion placement (as the spec's "Where it sits" says), and
  `extend/` in the Layout. The Functions section points to it.

## Acceptance criteria

1. An extension that registers a function `f` and is installed makes `select f(…)`
   return the expected rows on kostka and on the Spark-style engine. After
   `uninstall()`, the same query fails with an AnalysisError for an unknown function.
   Checked by: a test in `test/extend/`.
2. Installing an extension that registers a name that already exists (`upper`) fails
   with an ExtensionError naming it. No function of that extension stays registered:
   a second function it registered before the clash is gone too. Checked by: a test
   in `test/extend/`.
3. An `install` that throws after registering a function leaves that function
   unregistered, and the error names the extension's line. Checked by: a test in
   `test/extend/`.
4. A function of an extension that throws a TypeError in a query stops the query with
   an ExtensionError that names the function and the extension's line, on both
   engines. A function that throws an `ExecutionError` (from `kostka.errors`) stops
   it with that ExecutionError unchanged. Checked by: a test in `test/extend/`.
5. Source with a syntax error fails to install with an ExtensionError that names its
   line and column. Source whose default export is not a function fails with an error
   saying `install` is missing. Source over 64 KB is refused before it is loaded.
   Checked by: a test in `test/extend/`.
6. Every member of the `kostka` object appears in `kostka.docs`, and every entry of
   `kostka.docs` is a member. The object is frozen: assigning to a member throws in
   strict mode. Checked by: a test in `test/extend/`.
7. `unregister` of a name the scope did not register fails an assertion, and so does
   uninstalling an extension twice. Checked by: a unit test.
8. `test/architecture.test.ts` fails when a file under `src/sql/` imports
   `src/extend/` (seen in a scratch edit), and passes on the change. Checked by: the
   test.
9. Without an extension, `test/api/golden.test.ts` and
   `test/api/sql-vs-sqlite.test.ts` pass unchanged. Checked by: `npm test` and CI.
10. The type check and `npm test` pass; `npm run build` succeeds; CI passed on the
    last commit.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
