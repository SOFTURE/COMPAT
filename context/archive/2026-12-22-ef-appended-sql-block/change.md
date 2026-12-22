---
status: archived
roadmap_item: null
---

# Change: ef-appended-sql-block

Source: issue #178 (review loop). Important: a hand-written `BEGIN ... END` block appended to a SQL Server EF script was attributed to the last, already deployed migration, so what it does was not reported.

Scope: `src/layers/sql-migrations/ef-script.ts`, `src/sql/statements.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it; the end of a guarded block was the last `END` before the next guard or the end of the file.
