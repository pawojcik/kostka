---
id: 11-prose-line-width-check
status: todo
depends_on: [04-one-worker-per-node]
origin: "adhoc: overlong or badly wrapped prose lines sent tasks 03 (rounds 1 and 2) and 04 (round 1) back to their implementors; a check that runs before the push catches them with no review round"
---

# 11: A check refuses overlong prose lines added since `main`

## Goal

A line of prose added or changed since `main` in a Markdown file, or in a comment of a
`.ts` file, that is longer than its file's width fails a check that an implementor runs
before pushing and that CI runs on every push. A reviewer then never has to report a
badly wrapped paragraph. Serves the spec's "Where the checks run" (cut review rounds and
wall time).

## Context

- Reviews of 03 and 04 sent back paragraphs left unwrapped after an edit (README.md,
  `tla/*.tla` comments). `implement-task` step 6 already asks for a rewrap; people and
  agents forget it.
- `main` already has long prose lines (about 80 in `README.md`, more in `AGENTS.md` and
  `LEARNINGS.md`): the check looks only at **lines added or changed since a base
  commit** (`git diff <base>`), like `tools/affected-tests.ts` does, so it needs no
  rewrap of the whole repository.
- Widths: Markdown 85 columns (the README's); `.ts` comments as the code's width
  (measure what the repository uses before choosing, and say it in the Log). Lines
  that can't be wrapped are not prose and are skipped: fenced code blocks, table rows,
  headings, lines with a URL, Mermaid blocks. Say any other skip in the script's
  header with why.
- Where it runs: an `npm run` script (for example `npm run lint:prose -- main`) that
  `implement-task` names in step 6 next to the type check, and a CI step that compares
  with the base of the push (on a task branch: `origin/main`; on `main`: the previous
  commit). Keep it cheap: it reads only the diff.
- `tools/` holds the repository's scripts (`tools/ci.ts`, `tools/affected-tests.ts`),
  with unit tests in `test/tools/`.

## Acceptance criteria

1. The check fails, naming the file, line and length, when a changed Markdown line of
   prose is longer than 85 columns, and passes when the only long changed lines are
   code, tables, headings or URLs. Checked by: unit tests in `test/tools/` on given
   diffs (no git).
2. The same for a changed comment line in a `.ts` file over the chosen width. Checked
   by: unit tests in `test/tools/`.
3. Long lines that were on `main` and are unchanged don't fail it: the check passes on
   `main` itself against `HEAD~1`, and on this task's branch against `main`. Checked
   by: the two runs, in the Log.
4. CI runs it on every push (task branches and `main`), and a push with an overlong
   changed prose line fails the run. Checked by: a scratch commit pushed to the task
   branch that CI fails for that reason (its run URL in the Log), then removed.
5. `implement-task` step 6 and `AGENTS.md` (Commands) name the command; `README.md`'s
   Tests section says what it checks.
6. The type check passes; CI passed on the last commit.

## Log

Append only, newest last. Implementors and reviewers write here: each round's notes,
each review, each change to the acceptance criteria with its reason.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
