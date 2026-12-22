---
status: archived
roadmap_item: null
---

# Change: client-usage-glued-query-strings

Source: issue #178 (review loop). Important (round 4): a query string glued to the path (`/api/pets${query}`) read as another path, so the operation was "not called" and a `breaking` finding turned `safe`.

Scope: `src/layers/client-usage/paths.ts`, `src/layers/error-codes/scope.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with three fetch-style client functions.
