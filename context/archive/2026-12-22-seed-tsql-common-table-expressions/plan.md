# Plan: seed-tsql-common-table-expressions

Input: change.md. Complexity: small.

## Goal
1. The text of the common table expressions is part of the write that follows them.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The write keeps its own kind (`upsert-query`, `delete-data`, `insert-query`), so the finding names the table; rows inside the expression are not compared one by one.
- A `WITH ... SELECT` before another write is left as it was.
- Rows that reach a write through a variable or a temporary table filled by a query are a documented limit.

## Progress
- [x] Reader of a write after common table expressions
- [x] Tests: 6 fail without the fix; one pins a query before an insert
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
