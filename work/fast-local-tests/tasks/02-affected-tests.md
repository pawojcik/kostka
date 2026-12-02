---
id: 02-affected-tests
status: in-progress
depends_on: [01-local-tier]
origin: planned
---

# 02: Running only the affected tests

## Goal

`npm run test:changed` runs, in the local tier, only the test files that depend on a
file changed since `HEAD` (or since a commit given as an argument), and says why it
runs each. Serves G3, and G5 for the README.

## Context

Read the spec's **Only the affected tests**. Start from `package.json`, `tools/` (for
how a tool script looks: a first comment, plain Node, no dependencies) and the
imports in `test/` and `src/` (relative, ending in `.ts`, `.tsx` in `src/ui/`; some
are dynamic `import("…")`). Keep the graph as a function with no git and no file
system of its own (it is given the files and their contents), so it can be tested
directly; the script around it reads git and the files.

## Acceptance criteria

1. With only `src/ui/app/tutorial.tsx` changed, the graph selects exactly the test
   files that import it, transitively; with only `README.md` changed, none; with
   `package.json` or an unknown file in `test/helpers/` changed, all of them. Each
   selected file comes with the changed file it reaches. Checked by:
   `test/tools/affected-tests.test.ts`, on a small graph made in the test and on the
   repository's real graph.
2. Dynamic imports and imports through `test/helpers/` are followed: a test that reaches
   a changed file only through a helper is selected. Checked by: the same test file.
3. `npm run test:changed` takes the changed files from git (staged, unstaged and
   untracked since `HEAD`, or since a given commit with `-- <commit>`), prints which
   files it runs and why, runs them in the local tier, and exits with `node --test`'s
   exit code; with no affected file it prints that and exits 0. Checked by: running it
   with a change to `src/ui/app/tutorial.tsx`, with a change to `README.md`, and with a
   test made to fail.
4. `README.md`'s Tests explains `npm run test:changed` and its limit (most tests
   reach `src/node.ts`). Checked by: review.
5. The type check passes, `npm test` passes, and `npm run build` succeeds.

## Log

## Stats

| round | role | started | minutes | tokens |
|---|---|---|---|---|
