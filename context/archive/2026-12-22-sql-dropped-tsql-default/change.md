---
status: archived
roadmap_item: null
---

# Change: sql-dropped-tsql-default

Source: issue #178 (review loop). Important (round 11): `ALTER TABLE dbo.Orders DROP CONSTRAINT DF_Orders_Status`, as SSDT writes it for a removed default, gave no finding, although old builds that leave the column out insert NULL or fail; the Postgres form is `drop-default`.

Scope: `src/layers/sql-migrations` (the new `dropped-defaults.ts`, `column-defaults.ts`, `classify.ts`, `sql-migrations-layer.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool: no finding for the source, exit 0, beside a `drop-default` for the Postgres twin.
