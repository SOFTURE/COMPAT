---
status: archived
roadmap_item: null
---

# Change: client-usage-possible-paths

Source: issue #178 (review loop). Important (round 15): a query string that code collects, or one with seven filters, failed the whole `client-usage` layer; a request behind a base in a class field, an object or a variable (`${this.url}/${id}`) read as "not called", so the removal of its operation turned `safe`; `PETS + "/" + id` failed the layer on every release.

Scope: `src/layers/client-usage` (the new `possible-paths.ts` in place of `built-paths.ts` and `separators.ts`; `read-typescript-client.ts`, `paths.ts`, `refine.ts`, `refine-rollback.ts`, `client-usage-layer.ts`), `tokenize.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each with the command line tool and the real oasdiff, and compared the reader with the one before the last five commits.
