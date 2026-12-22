---
status: archived
roadmap_item: null
---

# Change: layers-round-twelve

Source: issue #178 (review loop). Important (round 12): `returnedBy` turned a new error code `safe` when an endpoint added in the release ends with the path the client already calls (`/admin/carts/{id}/items` next to `/carts/{id}/items`). Minor: four findings that another file, a literal or a lockfile hid or misnamed.

Scope: `src/layers/error-codes/scope.ts`, `src/layers/dependencies/classify.ts`, `src/layers/outbound`, `src/layers/client-usage/client-usage-layer.ts`, `src/layers/config/classify.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, the old build against the new one.
