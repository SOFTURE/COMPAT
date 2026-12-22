---
status: archived
roadmap_item: null
---

# Change: sql-minor-findings-round-twelve

Source: issue #178 (review loop). Minor (round 12): the tool's own config counted as a writer, a moved seed counted as new rows, SQL outside EF guards was not known at the base, and four smaller wrong verdicts.

Scope: `src/layers/sql-migrations` (`base-evidence.ts`, `sources.ts`, `rules.ts`, `dropped-defaults.ts`, `insert-guards.ts`, `preconditions.ts`), `src/layers/seed` (`seed-layer.ts`, `classify.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: every case was reproduced with the command line tool.
