# Learnings

### An agent can't add a dependency: the user installs it before the task starts

- **Kind:** planning
- **Seen:** 2026-12-04 (01)
- **Evidence:** task 01 round 1: the permission check refused `npm install` from the
  implementor, although the spec recorded the user's approval; the task stopped until
  the user ran the install in the worktree.
- **Do:** when a plan adds a dependency, the orchestrator asks the user to install
  it (pinned, with `PATH=/home/pwojcik/.local/node/bin:$PATH`) in the main checkout,
  committed to `main` and pushed, before the task that needs it starts. Installing in
  a worktree replaces its `node_modules` link with a folder of its own; in the main
  checkout use `--no-save` while a task branch carries the `package.json` change.

### A query without FROM is an AnalysisError

- **Kind:** gotcha
- **Seen:** 2026-12-05 (01)
- **Evidence:** task 01 report: `select f()` fails with "a query needs FROM".
- **Do:** a test of a function runs its query over a table (a one-row table made in
  the test).

### A registry lookup handed to outside code must not expose the domain's objects

- **Kind:** review
- **Seen:** 2026-12-05 (01)
- **Evidence:** review of 01 round 1 (finding 1): `kostka.functions.lookup` returned
  the registry's mutable function, so an extension could change a built-in.
- **Do:** whatever a facade hands to code outside kostka is a frozen copy, and a test
  assigns to it and checks the domain's object is unchanged.

### A test that imports only a registry module sees an empty registry

- **Kind:** gotcha
- **Seen:** 2026-12-05 (01)
- **Evidence:** task 01 round 2: built-ins are registered by importing
  `core/functions/index.ts`; without it `lookup(x) === lookupFunction(x)` passed as
  `undefined === undefined`, and the scope did not refuse `upper`.
- **Do:** import the module that fills a registry (`core/functions/index.ts`), and
  assert a lookup found something before comparing it.
