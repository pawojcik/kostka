# Stats

| task | origin | status | rounds | implement tokens | review tokens | implement min | review min | waiting min | wall minutes | extra rounds for |
|---|---|---|---|---|---|---|---|---|---|---|
| 01-rules-api | planned | approved | 1 | 222k | 100k | 26 | 3 | 2 | 31 | |
| 02-join-strategies | planned | approved | 2 | 309k | 128k | 49 | 4 | 1 | 54 | docs (a paragraph not rewrapped), test (a helper's test computed with itself) |
| 03-skip-files-tutorial | planned | approved | 1 | 323k | 103k | 39 | 4 | 0 | 43 | |
| 04-range-join-tutorial | planned | approved | 1 | 107k | 118k | 51 | 3 | 1 | 55 | |
| 05-local-tier-under-a-minute | adhoc | approved | 2 | 282k | 93k | ~30 | 5 | ~180 | 195 | docs (a garbled comment) |
| **total** | 1 ad hoc | 5 approved | 7 | 1239k | 542k | ~195 | 19 | ~184 | ~378 | |

- **Project:** started 2026-12-06 01:09, finished 2026-12-06 07:31 (the last merge).
- **Criteria changed:** 0 tasks. **Blocked:** 0.
- **Where the time went:** about 3 of the 6.4 hours were the wait for the 5-hour usage
  limit during task 05 (04:2x to 07:10). Without it, each task took 31-55 minutes,
  mostly the implementor's own work; CI was always done before the review ended,
  so merges never waited on it. The ad hoc task 05 came from the local tier going
  over a minute again, which a planning learning now asks the tutorial tasks to
  budget for.
