---
status: archived
roadmap_item: null
---

# Change: review-round-18-minors

Source: issue #178 (review loop). Minor (round 18): an object behind a default export that a client reached by `require`, `import()` or `import * as` and handed on counted as not handed on; the search for objects of a client read every file once per object; a migration whose line endings or byte order mark changed was `migration-modified`.

Scope: `src/layers/client-usage` (`object-uses.ts`, `module-names.ts`, `refine.ts`), `src/layers/sql-migrations/sources.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each with the built package; 300 objects and 1500 files took 12.6 seconds.
