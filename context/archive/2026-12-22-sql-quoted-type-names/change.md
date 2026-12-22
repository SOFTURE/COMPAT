---
status: archived
roadmap_item: null
---

# Change: sql-quoted-type-names

Source: issue #178 (review loop). Important (round 8): `ALTER TABLE [dbo].[Orders] ADD [RowVersion] [timestamp] NOT NULL` was `add-required-column` (`breaking`), because the type in brackets was not read.

Scope: `src/layers/sql-migrations/rules.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the default gate; SSMS and tools like it write every type in brackets. The definition is searched for keywords with quoted names blanked, and the type went with them.
