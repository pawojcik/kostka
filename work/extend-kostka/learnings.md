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

### A broken copy that fails to load passes a "fails its check" test vacuously

- **Kind:** gotcha
- **Seen:** 2026-12-05 (02)
- **Evidence:** task 02 round 1: a mutation with a syntax slip failed every check,
  so it looked like it failed the check it was about.
- **Do:** a test that a broken copy fails one check also asserts that the other
  checks pass on it, so the copy is broken only where it means to be.

### node:sqlite binds every JS number as a double

- **Kind:** gotcha
- **Seen:** 2026-12-05 (02)
- **Evidence:** task 02 round 1: `(e - s) / n` over untyped columns gave fractions,
  not SQLite's integer division.
- **Do:** declare a reference table's columns with their SQLite types (`integer`)
  before comparing integer arithmetic with kostka's.

### A check that a message names a list of words matches whole words

- **Kind:** review
- **Seen:** 2026-12-05 (02)
- **Evidence:** review of 02 round 1 (finding 1): the unknown-unit check used a
  substring match, so a message without "second" passed ("millisecond" holds it).
- **Do:** when a check or a test asserts that a message names several words, match
  each as a whole word (`\b…\b`), and add a case that leaves one out.

### A test with a fake clock moves it past the limit, or a wrong answer hangs it

- **Kind:** gotcha
- **Seen:** 2026-12-05 (03)
- **Evidence:** task 03 round 1: a test that a run refuses a wrong answer hung,
  rather than failed, when the code accepted the answer and waited for more.
- **Do:** a test that drives a fake clock advances it past every limit at its end,
  so a broken rule fails the test instead of hanging it.

### A comment says which side checks a fact, and only the sides that do

- **Kind:** review
- **Seen:** 2026-12-05 (03)
- **Evidence:** review of 03 round 1 (finding 1): "both sides check that order",
  but only the page did.
- **Do:** where a comment or the README says a fact is checked on both sides of a
  boundary (as AGENTS.md asks), point to each check; if one side doesn't, either add
  the check or say only the other side makes it.

### CodeMirror draws only the lines in view

- **Kind:** gotcha
- **Seen:** 2026-12-05 (04)
- **Evidence:** task 04 round 1: reading `.cm-line` in a CDP script returned only part
  of a long file.
- **Do:** read an editor's text in a browser check from its state
  (`.cm-content`'s `cmTile.view.state.doc`), not from the lines drawn.

### Every new piece of data a test can run gets a test that runs it

- **Kind:** review
- **Seen:** 2026-12-05 (04)
- **Evidence:** review of 04 round 1 (blocking): each step's new `example` query was
  run by no test, only step 3's by the browser check.
- **Do:** when a change adds runnable data (example SQL, a query per step, a starter
  per step), a test loops over every item and runs it, and asserts the loop reached
  each one.

### The guard refuses a whole command that mixes git with other commands

- **Kind:** gotcha
- **Seen:** 2026-12-05 (04)
- **Evidence:** task 04 round 2: a command with a Python edit and a git call was
  refused as a whole, and the README rewrap in it was lost without notice.
- **Do:** never put an edit and a git call in one command; after an edit made through
  the shell, check `git diff` before committing.

### The page's bundle must not reach the loader

- **Kind:** review
- **Seen:** 2026-12-05 (04)
- **Evidence:** task 04 round 2: the page imported the tutorials and `API_DOCS`,
  which pulled sucrase into `app.js` (62 KB); data and docs moved to modules that
  don't import the loader, and an architecture test guards it.
- **Do:** what the page needs from a module that also does work (tutorials' data,
  docs) lives apart from that work, and a test checks the page's imports.

### A project that adds test files pushes the local tier over its minute

- **Kind:** planning
- **Seen:** 2026-12-05 (05)
- **Evidence:** after task 04, `npm test` took 61-69 s (49-54 s before); ad hoc
  task 05 was needed, as in the project before this one.
- **Do:** a task that adds a test file over 2 s also chooses which of its cases the
  local tier keeps (`pick`), and the plan of a project that adds tests sets a budget
  of seconds for them in the local tier.

### Generated data in a local test: the smallest scale that still reaches the rules

- **Kind:** gotcha
- **Seen:** 2026-12-05 (05)
- **Evidence:** task 05: `loadSsb(0.01)` took 5 of a planner test's 11 s; at 0.002
  the plan still has shuffles, broadcasts and multi-file scans, at 0.001 it doesn't.
- **Do:** a local-tier test that loads generated data uses the smallest scale whose
  plan still reaches its rules, and asserts the shape it needs (so a smaller scale
  fails the test instead of passing it vacuously).

### The machine's locale writes decimal commas

- **Kind:** gotcha
- **Seen:** 2026-12-05 (05)
- **Evidence:** task 05: `sort -rn` and `awk` printf gave `7,0` in a table of seconds.
- **Do:** run `sort`, `awk` and `printf` with `LC_ALL=C` when they handle numbers.

### A sentence about the code says no more and no less than the code

- **Kind:** review
- **Seen:** 2026-12-05 (01, 03, 04, 05)
- **Evidence:** extra rounds for docs in 4 of 5 tasks: an "it" that named the wrong
  thing (01), "both sides check" where one did (03), a comment lost when code moved
  (04), "each kind with one engine" where one kind ran with both (05).
- **Do:** reread each sentence and comment you changed against the code before you
  report; code you move keeps its comments. (Added to `implement-task`'s self-review.)
