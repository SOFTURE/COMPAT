# Plan: drop-and-truncate-lists

Input: change.md. Complexity: small.

## Goal
1. Every name of a `DROP` or `TRUNCATE` list has its own finding.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Text after a name other than an argument list or `*` ends the list, so the next statement of a T-SQL script without semicolons is not read as names.
- An unreadable name in the list is `unreadable-sql`.

## Progress
- [x] List reader
- [x] Tests: 7, of which 6 fail without the fix and 1 pins a T-SQL script without semicolons
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
