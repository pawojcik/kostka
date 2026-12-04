---
id: 11-prose-line-width-check
status: approved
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

### Round 1: implementation (2026-12-04)

Commit `3e9134b` (`node-workers-prefetch/11-prose-line-width-check: npm run lint:prose
refuses changed prose lines over their width; CI's prose job`) on branch
`task/node-workers-prefetch/11-prose-line-width-check`. CI run of it, passed:
https://github.com/pawojcik/kostka/actions/runs/47258965713

What was built:
- `tools/prose-width.ts` (`npm run lint:prose [-- <commit>]`): pure `changedLines`
  (parses `git diff --unified=0`), `widthOf`, `longLines`, `describeLongLines`; the
  script diffs the working tree against `git merge-base <commit> HEAD` (so lines main
  changed after the branch was cut don't count) and counts every line of an untracked
  file. Exit 1 with `path:line: N columns, more than W` per line and what to do.
- CI: a `prose` job in `.github/workflows/deploy.yml` (checkout with `fetch-depth: 0`,
  no `npm ci`). Base: on `main`, `github.event.before` (the commit main was at before
  the push, so a fast-forward of several task commits is checked whole), or `HEAD~1`
  when that is unknown; elsewhere `origin/main`. `build` needs it too.
- Widths. Markdown 85. Comments in `.ts`/`.tsx`/`.mjs`: 90, indentation included.
  Measured over the 3712 whole-line comment lines in `src/`, `test/`, `tools/`:
  lengths 84-87 have 216-293 lines each, 88 has 37, 89-91 about 20 each, then a
  handful each up to 124; so the code wraps comments at about 87-88, and 90 leaves a
  little slack.
- Skips beyond the task's list (in the script's header with why): the YAML front
  matter (a skill's `description:` line), a line that is one word after its marker (a
  long path or code span), a comment at the end of a code line (code is not checked).
  Two Markdown sources are skipped whole: `work/` (task Logs written by agents and
  committed by the orchestrator on `main`; checking them would fail `main`'s CI) and
  `LEARNINGS.md` (`fold-learnings` writes each `Do:` bullet as one line, up to 634
  columns). `.tla` is not checked (not in the criteria; its comments sit among
  formulas).
- Since ADRs and `AGENTS.md` are checked and `run-project` pushes them straight to
  `main`, `run-project` step 5 now says to run `npm run lint:prose -- origin/main`
  before that push.

Criteria:
1. `test/tools/prose-width.test.ts`, "longLines in Markdown" (long prose lines fail
   with path, line, length, limit; list items and quotes included; columns are code
   points; code, Mermaid, front matter, tables, headings, URLs and single words pass,
   and the same lines out of their blocks fail; a line after a closed fence and after
   a `---` rule is checked) and `changedLines` on a given diff (changes, additions,
   removals, a deleted file, a new file). Mutations, each run and restored: limit +1
   (3 fail), no table skip (1), fences never open (1), no URL skip (2), no front
   matter (1), bytes instead of code points (1), only `//` as a comment marker (1).
2. Same file, "longLines in code": `//`, `/**`, ` * ` and `/*` lines over 90 fail;
   code, an end-of-line comment and a string pass; URL and one-word comments pass.
3. `node tools/prose-width.ts main` on this branch: "No line of prose changed since
   main is longer than its file's width." On `main` against `HEAD~1`: run while this
   worktree's HEAD was `main` (b49b3e9) with only this task's new files uncommitted (a
   superset of main's diff): passes; also against `HEAD~2`, `~3`, `~4`, `~8`. Against
   `HEAD~40` it names 26 lines (README, ADR 0008, `tools/ci.ts:93`,
   `tools/tla-traces.ts:440`), so it does find real ones.
4. Scratch commit `e32bc06` (a 98-column line in README) pushed to the task branch:
   the `prose` job failed with `README.md:1765: 98 columns, more than 85`
   (https://github.com/pawojcik/kostka/actions/runs/47258825002, job
   https://github.com/pawojcik/kostka/actions/runs/47258825002/job/144793006081). Then
   removed (branch reset to `3e9134b` and force-pushed; that run cancelled).
5. `implement-task` step 5 (checkpoints) and step 6 name `npm run lint:prose -- main`;
   `AGENTS.md` names it in Workflow (before you push) and Commands; `README.md`'s
   Tests section has a "Prose line width" paragraph, the CI paragraph lists the
   `prose` job, and Layout and the commands paragraph name the script.
6. The type check passes; `npm run test:changed -- main` ran every test file
   (package.json changed): 414 passed in 51.6 s; `npm run build` passes. CI on
   `3e9134b` passed (run above).

Gotchas:
- The check found two of my own new lines at 86 columns before the first push. A
  Python `textwrap` rewrap of a paragraph split a code span (`npm run` / `lint:prose`)
  across lines; `break_long_words=False` doesn't stop that, so read the diff after.
- `gh run view --log-failed` printed nothing for the failed `prose` job while other
  jobs of the run were still going; `gh api
  repos/<owner>/<repo>/actions/jobs/<job-id>/logs` gave the job's log.
- A module-level `const URL = /…/` shadows the global `URL` that the script's
  `new URL("..", import.meta.url)` needs: "URL is not a constructor".

### Round 1: review of 3e9134b (2026-12-04)

**Verdict:** Approved

**CI:** https://github.com/pawojcik/kostka/actions/runs/47258965713 on `3e9134b`:
passed.

Checks run in the worktree: the type check passes; `npm run build` passes;
`npm run test:changed -- main` ran the whole local tier (package.json changed): 414
passed in 47.9 s; `node tools/prose-width.ts main` passes.

#### Acceptance criteria

| # | criterion (short) | verdict | evidence |
|---|---|---|---|
| 1 | long changed Markdown prose fails with file, line, length; code, tables, headings, URLs pass | Met, tested | `test/tools/prose-width.test.ts`: "longLines in Markdown" (5 tests), "changedLines", "describeLongLines". Mutations I ran: no heading skip (1 test fails); no prose filter at all (3 fail). |
| 2 | the same for `.ts` comments over the chosen width (90, measured) | Met, tested | same file, "longLines in code" (3 tests); the width's measurement is in the Log and the script's header. |
| 3 | unchanged long lines on `main` don't fail it | Met, checked by runs | on the branch against `main`: passes (I ran it). On `main` itself: I ran `changedLines` + `longLines` on `git diff main~1 main` (and `main~2`, `main~5`, `4163c91`) with the files read from `main` by `git show`: 0 long lines each. |
| 4 | CI runs it on every push; an overlong line fails the run | Met, checked by a run | the `prose` job in `.github/workflows/deploy.yml`, and `build` needs it; the scratch commit's run https://github.com/pawojcik/kostka/actions/runs/47258825002 failed with `README.md:1765: 98 columns, more than 85`; the branch no longer has that commit (`git log main..HEAD` is `3e9134b` only). |
| 5 | `implement-task` step 6, `AGENTS.md` Commands, README Tests | Met | the diff of `.claude/skills/implement-task/SKILL.md` (steps 5 and 6), `AGENTS.md` (Workflow and Commands), `README.md` ("Prose line width", the CI paragraph, Layout, the commands paragraph). |
| 6 | type check; CI on the last commit | Met | above. |

#### Domain concepts

None: `tools/prose-width.ts` is a repository script, not a domain layer. Its header
says what it checks, the widths and why, and every skip with its reason; the pure
parts (`changedLines`, `widthOf`, `longLines`, `describeLongLines`) are tested with no
git and no file.

#### Findings

1. **Note**: `tools/prose-width.ts:121` (the comment regex)
   - **What:** any `.ts` line whose text starts with `*` counts as a comment, so a line
     of code that continues a product on a new line (`  * factor`) would be checked as
     prose. The repository doesn't write code that way today.
   - **Do:** nothing now; if it ever trips, only count a `*` line inside an open
     `/* … */` block.
2. **Note**: `tools/prose-width.ts:139` (`markdownProse`)
   - **What:** an indented code block (4 spaces, no fence) is checked as prose. The
     repository fences its code blocks, so this doesn't trip today.
   - **Do:** nothing now; mention it in the header if a Markdown file ever uses one.

## Stats

Written only by the orchestrator.

| round | role | started | minutes | tokens |
|---|---|---|---|---|
| 1 | implement | 2026-12-04 04:17 | 12 | 113k |
| 1 | review | 2026-12-04 04:29 | 3 | 67k |
