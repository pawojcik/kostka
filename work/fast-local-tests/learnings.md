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
