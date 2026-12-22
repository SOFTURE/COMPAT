---
status: archived
roadmap_item: null
---

# Change: postgres-leading-definition

Source: issue #178 (review loop). Important: a Postgres script that starts with a function, view, trigger or procedure definition was read as one statement, so later breaking statements were not reported.

Scope: `src/sql/statements.ts` and tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it; the cause is one condition in `splitStatements`.
