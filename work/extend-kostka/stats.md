# Stats

| task | origin | status | rounds | implement tokens | review tokens | implement min | review min | waiting min | wall minutes | extra rounds for |
|---|---|---|---|---|---|---|---|---|---|---|
| 01-extension-api | planned | approved | 2 | 499k | 90k | 33 | 5 | 3 | 41 | contract (a lookup that handed out a mutable built-in), docs (wording) |
| 02-checks-and-timestamp-diff | planned | approved | 2 | 230k | 98k | 30 | 3 | 2 | 35 | test (a substring match passed a message without a unit) |

- **Project:** started 2026-12-04 23:41.
- **Criteria changed:** 0 tasks. **Blocked:** 0.
- **Where the time went:** in 01, waiting on the user to install the new dependencies
  (the permission check refuses `npm install` from an agent). Changed: the
  dependency for task 04 was installed in the same step, so no later task waits on one.
