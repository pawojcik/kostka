# Stats

| task | origin | status | rounds | implement tokens | review tokens | implement min | review min | waiting min | wall minutes | extra rounds for |
|---|---|---|---|---|---|---|---|---|---|---|
| 01-ci-matrix-and-tla-tiers | planned | approved | 1 + fixes | 205k | 85k | 68 | 2 | 5 | 75 | none (approved with fixes: one stale comment) |
| 10-local-tier-under-a-minute | adhoc | approved | 1 | 146k | 78k | 29 | 3 | 1 | 32 | none |
| 02-fix-limit-bug | planned | approved | 1 + fixes | 206k | 75k | 19 | 3 | 1 | 23 | none (approved with fixes: stale text of the old rule in 5 places) |

- **Project:** started 2026-12-03 22:53.
- **Where the time went:**
  - 01: almost all of it in the implementor (66 min), about 22 min of that a local `npm run tla` on the Pi, now left to CI; review 2 min; approved with fixes saved a round.
  - 10: 29 min implementing, 3 min review, approved in one round; `npm test` is now about 43 s, which every later reviewer runs.
  - 02: 23 min wall; stale text of a changed rule was the finding a second time, so it went into `implement-task`'s self-review list.
