# Stats

| task | origin | status | rounds | implement tokens | review tokens | implement min | review min | waiting min | wall minutes | extra rounds for |
|---|---|---|---|---|---|---|---|---|---|---|
| 01-ci-matrix-and-tla-tiers | planned | approved | 1 + fixes | 205k | 85k | 68 | 2 | 5 | 75 | none (approved with fixes: one stale comment) |
| 10-local-tier-under-a-minute | adhoc | approved | 1 | 146k | 78k | 29 | 3 | 1 | 32 | none |
| 02-fix-limit-bug | planned | approved | 1 + fixes | 206k | 75k | 19 | 3 | 1 | 23 | none (approved with fixes: stale text of the old rule in 5 places) |
| 03-model-cores-and-prefetch | planned | approved | 2 + fixes | 223k (first run's not reported) | 187k | 32 | 6 | ~89 (85 paused at the usage limit) | 124 | test (a limit's check shown on a case that can't break it); docs (overlong lines, twice) |
| 04-one-worker-per-node | planned | approved | 1 + fixes | 357k | 140k | 63 | 9 | ~1 | 73 | docs (a claim true only under an unstated simplification; an unwrapped paragraph) |
| 11-prose-line-width-check | adhoc | approved | 1 | 113k | 67k | 12 | 3 | ~2 | 14 | |
| 05-queue-limit-per-worker | planned | approved | 2 | 261k | 162k | 37 | 6 | ~178 (about 170 paused at the usage limit) | 221 | test (a limit not tested while work runs; an order not tested with different ready times) |
| 06-prefetch | planned | approved | 1 + fixes | 174k | 133k | 50 | 3 | ~1 | 54 | test (a state flag of the view with no test) |
| 07-trace-validation-cores | planned | approved | 2 | 360k | 170k | ~45 | 6 | ~170 (paused at the usage limit) | 221 | test (a new public method with no unit test) |
| 08-nodes-charts | planned | approved | 1 + fixes | 229k | 118k | 45 | 11 | ~1 | 57 | docs (an overlong comment line that `lint:prose` skipped for its URL) |
| 09-tutorials-and-docs | planned | approved | 1 | 219k | 88k | 31 | 12 | ~1 | 44 | |
| 12-local-tier-under-a-minute-again | adhoc | approved | 1 | 122k | 60k | 23 | 2 | ~1 | 25 | |
| **total** | 2 ad hoc | 12 approved | 15 | 2615k | 1363k | 454 | 66 | ~451 (about 425 paused at usage limits) | 963 | test ×3, docs ×3 |

- **Project:** started 2026-12-03 22:53, finished 2026-12-04 15:10.
- **Criteria changed:** 0 tasks. **Blocked:** 0. **Dropped:** 0.
- **Where the time went:**
  - 01: almost all of it in the implementor (66 min), about 22 min of that a local `npm run tla` on the Pi, now left to CI; review 2 min; approved with fixes saved a round.
  - 10: 29 min implementing, 3 min review, approved in one round; `npm test` is now about 43 s, which every later reviewer runs.
  - 02: 23 min wall; stale text of a changed rule was the finding a second time, so it went into `implement-task`'s self-review list.
  - 03: 124 min wall, of which about 85 paused at the usage limit; one extra round for a missing mutation, and two fixes for overlong lines the rewrap moved instead of removing. A prose line-width check on CI is the next step if it comes back.
  - 04: 73 min wall, 57 of them implementing (a large change: 32 files, plus a browser check slowed by a full /tmp); review 9 min; approved with fixes, fixed in 6 min. Unwrapped prose came back, so ad hoc task 11 adds a check on changed lines before the push and on CI.
  - 11: 14 min wall, approved in one round. From now on `npm run lint:prose` catches overlong changed prose before the push and on CI (`work/` and `LEARNINGS.md` are skipped).
  - 05: 221 min wall, about 170 of them paused at the usage limit; 37 min implementing, 6 reviewing. One extra round: two new rules had no test that fails when they break (the second task with this finding), so `implement-task`'s self-review now asks to break every rule the diff adds.
  - 06: 54 min wall, 39 min implementing (golden fixture recorded again, tests that count threads fixed); approved with fixes, fixed in 11 min with no re-review.
  - 07: 221 min wall, about 170 paused at the usage limit. The traces found a real bug (a Limit's skip came after the refill), fixed. One extra round for a public method tested only through the simulation (the second task with that kind), so `implement-task`'s self-review now asks for a unit test per new public function, method and state field.
  - 08: 57 min wall, 38 min implementing (most of it checking the charts in headless Chromium, slowed by a full /tmp); review 11 min; approved with fixes. `lint:prose` now skips a line for a URL only when the URL can't fit on a line of its own, and checks `.js` comments too. The orchestrator cleared 240 MB of old TLC state from /tmp.
  - 09: 44 min wall, approved in one round; most of it walking all six tutorials in headless Chromium.
  - 12: 25 min wall, approved in one round: the local tier had crept to 61-66 s; a stale timing table and one search loop were the cause; now 49-54 s.
  - **Overall:** 963 min of wall time, of which about 425 were three pauses at the usage limit and 454 implementing. Reviews were short (66 min in all). Of 12 tasks, 5 were approved at once, 4 approved with fixes (no re-review) and 3 needed a second round. Kinds that sent work back twice became checks or self-review lines: the prose check (task 11), "break every rule your diff adds", "a unit test per new public method". The largest remaining cost is implementing large engine changes (04, 06: 50-63 min) and browser checks slowed by a full /tmp.
