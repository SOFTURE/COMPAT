# Plan: sql-false-alarms-round-two

Input: change.md. Complexity: small.

## Goal
1. No finding for T-SQL `#temp` tables and `@variables`, for a `rowversion` column, or for the versioning statement of a temporal table.
2. Folder migrations are read in the order they run, with numbers compared as numbers.
3. A nested statement beyond the depth limit is `unreadable-sql`, a seed `UPDATE ... SET Language = ...` stays whole, quoted key columns in a seed guard and names with letters beyond ASCII are read.

## Decisions (auto)
- Session tables are filtered where matches are collected, so no rule needs to know them.
- Left: adversarial quadratic input (20,000 common table expressions), changed `COPY` data in a seed (the statement itself is reported once), and helper copies between the two SQL readers.

## Progress
- [x] Code changes
- [x] Tests: 9, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
