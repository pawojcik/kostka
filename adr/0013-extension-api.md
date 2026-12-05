# 0013: Extensions: one `kostka` object, a scope per install, and a loader

- **Status:** Accepted (2026-12-05)
- **Project:** `work/extend-kostka/spec.md`
- **Affects:** `src/extend/` (`api.ts`, `extension.ts`, `load.ts`),
  `src/core/functions/registry.ts`, `src/core/errors.ts`,
  `src/engines/spark/executor/executor.ts`, `test/architecture.test.ts`

## Context

kostka is meant to be learned from, and adding something to an engine is one of the
best ways to learn it. Adding a scalar function was already one `register({...})`
call, but only code inside the source tree could make it. The workbench's engine runs
in a Web Worker built into one bundle with no module paths, so code typed in the
browser can't import kostka's files. Nothing could remove a function once registered,
and a function that failed with an ordinary JavaScript error was reported as a bug in
kostka.

## Decision

An **extension** is a TypeScript module whose default export is `install(kostka)`.
`kostka` is the **extension API**: one frozen object, a facade over hooks that
already exist in the domain. Each install has a **scope** that records what it
registered, so `uninstall()` removes it again. A **loader** turns the source into a
module: sucrase strips the types, then `import()` of a `data:text/javascript` URL.
The same path runs in Node and in the browser.

`extend/` is an outer ring of the onion, not a new domain: the extension points stay
in the domain modules they extend (`register` and the new `unregister` in
`core/functions/registry.ts`), and `extend/` only wires the outside into them. It
sits after `api/` and before `ui/` in the Layout. Only `ui/` and the tests import it,
and the page's bundle doesn't reach the loader (`test/architecture.test.ts` checks
both).

## Design

```mermaid
flowchart TD
  src["the reader's TypeScript source"] --> load["load.ts: sucrase, then import() of a data: URL"]
  load --> install["install(kostka)"]
  install --> api["api.ts: the frozen kostka object"]
  api --> scope["extension.ts: ExtensionScope (one per install)"]
  scope --> reg["core/functions/registry.ts: register, unregister"]
```

- `installExtension(source, name)` → `Extension` with `uninstall()`. A source over
  `MAX_SOURCE_BYTES` (64 KB) is refused before it is loaded. A syntax error is an
  `ExtensionError` with its line and column. A default export that isn't a function
  is refused, saying `install` is missing.
- `createApi(scope)` gives `kostka.functions` (`register`, `overloads`, `strict`,
  `lookup`), `kostka.errors.ExecutionError`, `kostka.time` (µs per second, minute,
  hour and day) and `kostka.docs`, which lists every member with its signature and
  doc. A test checks that the members and the docs agree. `API_DOCS` is the same list
  as a constant, for the workbench's reference panel. `lookup` gives a frozen copy,
  so an extension can't change a built-in.
- The scope's rules: `register` refuses a name that already exists, built in or from
  another extension, while the registry itself still replaces silently for the
  built-ins. It checks a function's fields, since the types are gone once loaded. It
  wraps every evaluator: a `KostkaError` passes through, and anything else becomes an
  `ExtensionError` naming the function and the extension's line (from the module's
  own `//# sourceURL`). So does a value that isn't of the function's type. If
  `install` throws, the scope closes before the error is reported, so a failed
  install leaves nothing registered. Unregistering a name the scope didn't register,
  or closing it twice, is an assertion.
- The Spark-style executor's `taskFailure` keeps an `ExtensionError` an
  `ExtensionError`. Before, the driver turned every `KostkaError` except out of
  memory and out of disk into a plain `ExecutionError`.
- `extend/` imports the built-ins through `core/functions/index.ts`, so a scope sees
  them, and refuses their names, even when nothing else has loaded them.

## Consequences

- A reader's code can add functions that work in queries on both engines, in
  completion and in the reference, and can be removed again; a new version replaces
  the old one.
- The reader's code runs in the page's own workers, with the page's rights,
  unsandboxed. Nothing stops synchronous code in the engine's worker: a function that
  loops forever in a query hangs it until the page is reloaded.
- An extension that reads `Math.random()` or the clock breaks determinism. Nothing
  enforces it.
- The API has only what functions need. The next project (window functions) adds
  hooks in the parser, the analyzer, the plan, the rules and both engines' planners:
  each goes into its domain module, and `extend/` only exposes it.
- Two dependencies: `sucrase` (about 200 KB, in the workers only) and
  `@codemirror/lang-javascript` (the workbench's editor).

## Alternatives considered

- **The reader edits kostka's real source in the browser**, with the worker rebuilt
  by esbuild-wasm: realistic, but it ships the whole source and about 10 MB of wasm.
  A step would have to be checked against an arbitrary edited codebase, and it needs
  no clean interfaces.
- **Plain JavaScript, with no type stripping**: the reader's code would differ from
  kostka's own TypeScript.
- **esbuild-wasm to transpile**: about 10 MB, where sucrase is about 200 KB and keeps
  every line where it was.
