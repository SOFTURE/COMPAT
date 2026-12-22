---
status: archived
roadmap_item: null
---

# Change: sql-files-from-outside-the-source

Source: issue #178 (review loop). Important (round 13): a migration kept outside the source until its release (`db/contract/V3__drop.sql`) counted as deployed when the release moved it in, so dropping a column of production gave no finding.

Scope: `src/layers/sql-migrations` (the new `possible-base.ts`, `sources.ts`, `classify.ts`, `sql-migrations-layer.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool on Flyway, timestamp and Prisma names; the build before the previous change reported the drop.
