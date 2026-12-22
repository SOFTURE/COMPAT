---
status: archived
roadmap_item: null
---

# Change: client-usage-open-requests

Source: issue #178 (review loop). Important (round 16): a request that gets its path from elsewhere in the file, `super("pets")` of a CRUD base class, `crud("pets")` of a factory or the `query` of an RTK Query endpoint, read as "not called", so the removal of its operation turned `safe`.

Scope: `src/layers/client-usage` (`possible-paths.ts`, `read-typescript-client.ts`, `paths.ts`), `src/layers/error-codes/scope.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both with the command line tool and the real oasdiff, against three earlier builds.
