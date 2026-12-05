# Stats

| task | origin | status | rounds | implement tokens | review tokens | implement min | review min | waiting min | wall minutes | extra rounds for |
|---|---|---|---|---|---|---|---|---|---|---|
| 01-extension-api | planned | approved | 2 | 499k | 90k | 33 | 5 | 3 | 41 | contract (a lookup that handed out a mutable built-in), docs (wording) |
| 02-checks-and-timestamp-diff | planned | approved | 2 | 230k | 98k | 30 | 3 | 2 | 35 | test (a substring match passed a message without a unit) |
| 03-session-and-check-worker | planned | approved | 2 | 185k | 79k | 27 | 2 | 805 | 834 | docs (a comment claimed a check that only one side made) |
| 04-learn-tab | planned | approved | 3 | 245k | 171k | 40 | 6 | 0 | 46 | test (example queries no test ran), docs (wrapping lost to the guard, a comment lost in a move) |
| 05-local-tier-under-a-minute | adhoc | approved | 2 | 140k | 66k | 32 | 3 | 1 | 36 | docs (a sentence that left out a case) |
| **total** | 1 ad hoc | 5 approved | 11 | 1294k | 508k | 162 | 19 | 811 | 992 | |

- **Project:** started 2026-12-04 23:41, finished 2026-12-05 16:20.
- **Criteria changed:** 0 tasks. **Blocked:** 0. **Ad hoc:** 1 (05, the local tier
  over a minute).
- **Where the time went:** most of the wall time is the 13 hours task 03's review
  waited on the weekly usage limit. Apart from that, implementing (162 min), then
  waiting on the user in 01 to install the new dependencies (the permission check
  refuses `npm install` from an agent). Changed: both dependencies went in at once, so
  no later task waited on one; and an extra round in 4 of 5 tasks was for docs (a
  sentence or comment that said more or less than the code), so the self-review list
  of `implement-task` now asks to reread each changed comment and README sentence
  against the code.
