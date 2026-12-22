---
status: archived
roadmap_item: null
---

# Change: sql-reader-gaps-round-ten

Source: issue #178 (review loop). Minor (round 10): SQL built from adjacent literals, the columns of a query before `\gexec`, included files, renames with a return code, rules of a domain, and harmless dynamic SQL in a seed were read wrongly or not at all.

Scope: `src/sql`, `src/layers/sql-migrations/rules.ts`, `src/layers/seed/seed-statements.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each one; the check of the fixes added `EXEC @rc = sp_executesql` and the later branches of a `UNION` before `\gexec`, which were silent too.
