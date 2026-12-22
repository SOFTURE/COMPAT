---
status: archived
roadmap_item: null
---

# Change: sql-edited-repeatable-migrations

Source: issue #178 (review loop). Important (round 8): an edited repeatable migration of Flyway or Evolve (`R__views.sql`) was only `migration-modified`, with the message that production never runs the edit, so a `DROP` in it passed the default gate.

Scope: `src/layers/sql-migrations/classify.ts`, `sources.ts` and `sql-migrations-layer.ts`, `README.md`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the CLI; both tools run a repeatable migration again when its content changes.
