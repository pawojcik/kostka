# Learnings

### On this Pi, test time is CPU, not cases: each Node process costs about 1 s to start

- **Kind:** gotcha
- **Seen:** 2026-12-02 (01)
- **Evidence:** the report of 01-local-tier, round 1: cutting cases left `npm test` at about 67 s; the compile cache and 4 groups in one process each brought it to 44 s.
- **Do:** before cutting test cases to save time, measure the cost of starting processes; run many small files in a few processes (`--test-isolation=none --test-shard`) with Node's compile cache.

### An option after the file list is ignored by `node --test`

- **Kind:** gotcha
- **Seen:** 2026-12-02 (01)
- **Evidence:** the report of 01-local-tier, round 1.
- **Do:** put `node --test` options before the files; `npm run test:full -- --test-reporter=…` does not change the reporter.

### A plan's candidate list was not enough to reach its time target

- **Kind:** planning
- **Seen:** 2026-12-02 (01)
- **Evidence:** 01-local-tier went beyond the spec's candidates (a new runner, `tools/test.mjs`, and the compile cache).
- **Do:** when a spec sets a time target, have its first task measure where the time goes (process start, setup, cases) before the plan names the remedies.

### A README paragraph left wrapped badly after an edit

- **Kind:** review
- **Seen:** 2026-12-01 (coordinator-tla-model 01), 2026-12-02 (01)
- **Evidence:** review of 01-local-tier round 1 (finding 1: README's "What the full tier checks" paragraph).
- **Do:** after editing a README paragraph, rewrap it whole to the file's width and read the diff.

### The worktree guard refuses mixed git commands and `git -C`; `pkill -f` kills the agent's shell

- **Kind:** gotcha
- **Seen:** 2026-12-02 (02)
- **Evidence:** the report of 02-affected-tests, round 1 (also seen in coordinator-tla-model 01).
- **Do:** run each git command in its own call, without `-C`; stop a process by its pid.

### Reviewers approve with "should fix" findings that matter

- **Kind:** review
- **Seen:** 2026-12-02 (02)
- **Evidence:** review of 02 round 1 approved with two "should fix" findings (selecting every file ran in 68 s instead of 45 s; a copied file-reading loop); the orchestrator sent them back as round 2.
- **Do:** a reviewer marks as blocking any finding that breaks a goal's promise (here, the local tier's time); "should fix" is for what can wait.

### A test that reads source as text is invisible to an import graph

- **Kind:** gotcha
- **Seen:** 2026-12-02 (02)
- **Evidence:** `test/architecture.test.ts` reads `src/` as text, so `test:changed` never selected it.
- **Do:** when selecting tests by imports, list the tests that read files instead of importing them, and give each an explicit rule.

### Agents can't push until a permission rule allows it

- **Kind:** planning
- **Seen:** 2026-12-02 (03)
- **Evidence:** 03's push to `task/**` was refused by the permission check; the user added rules in `.claude/settings.json` for `git push origin HEAD:refs/heads/task/*` (with and without `-f`) and `git push origin --delete task/*`.
- **Do:** when a plan has agents act outward (push, call a service), check first that the permission rules allow exactly that, and put the rule in the plan.

### `gh run list --commit` needs the full commit id

- **Kind:** gotcha
- **Seen:** 2026-12-03 (03)
- **Evidence:** the report of 03, round 1 addendum: a short sha listed nothing; the run also appears a few seconds after the push.
- **Do:** pass `$(git rev-parse HEAD)` to `gh run list --commit`, and retry for a few seconds after pushing.
