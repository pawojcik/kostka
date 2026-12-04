# 0012: CI runs parallel jobs, the model checks have two tiers, and a prose check

- **Status:** Accepted (2026-12-04)
- **Project:** `work/node-workers-prefetch/spec.md`
- **Affects:** `.github/workflows/deploy.yml`, `tools/ci.ts`, `tools/test.ts`,
  `tools/tla.mjs`, `tools/prose-width.ts`, `tla/MC*.cfg`, `package.json`,
  `.claude/skills/` (`implement-task`, `review-task`, `run-project`), `AGENTS.md`,
  `README.md`

## Context

ADR 0007 set up two test tiers, CI on task branches, and a local tier in 4
`--test-shard` groups (`tools/test.mjs`). By the start of this project, CI ran the
whole full tier and `npm run tla` one after another; the larger model instances this
project needed would not fit in that; the local tier had grown to 67 s; and
agents ran slow checks on the Pi that CI could run faster. Reviews kept sending
back badly wrapped prose.

## Decision

- **CI jobs in parallel:** `tools/ci.ts` makes the lists (`lists` job): the full
  tier in groups of test files (`TEST_GROUPS`; a file in no group or two fails CI),
  and one job per model configuration, plus `--traces` and `--mutations`.
- **Two tiers of model checks:** a `.cfg` with the line `\* Tier: full` is a larger
  instance that only CI runs (`MCShuffleJoinCores`, `MCTwoStops`, `MCJoinLimit`).
  `npm run tla` runs the local tier.
- **Local tier in 2 balanced groups:** `tools/test.ts` hands out files slowest first
  to the group with the fewest seconds so far, from measured times (`SLOW_FILES`).
  2 groups, not 4: the Pi is bound by memory.
- **Prose line width:** `npm run lint:prose -- <commit>` (`tools/prose-width.ts`)
  fails on a line of prose, added or changed since the commit, longer than its file's
  width (Markdown 85, comments in code 90). CI runs it on every push, in a job of
  its own, against the push's base. It skips code, tables, headings, and a line whose
  longest word (a URL, a path) can't fit on a line of its own; `work/` and
  `LEARNINGS.md` are not checked.
- **Agents rely on CI:** implementors push at checkpoints and review themselves while
  CI runs; reviewers run only the type check, the build and the changed tests, and
  check CI at the end.

## Design

```mermaid
flowchart LR
  push --> lists
  lists --> T1[test group 1] & T2[test group …] & L1[tla MC… local] & F1[tla MC… full] & TR[tla --traces] & MU[tla --mutations]
  push --> TC[type check]
  push --> PR[prose line width]
```

## Consequences

- CI's time is the slowest job's (a full-tier model configuration, a few minutes),
  not the sum.
- The local tier's time drifts as tests are added; `SLOW_FILES` is measured again
  when it does (ad hoc tasks 10 and 12 of this project).
- Long prose lines already in the repository stay until someone edits them.

## Alternatives considered

- **Rewrap the whole repository and check every line:** a large diff with no other
  gain; checking changed lines stops new ones.
- **4 local groups:** faster on a machine with more memory; on the Pi they swap.
