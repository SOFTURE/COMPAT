# Plan: tsql-without-semicolons

Input: change.md. Complexity: small.

## Goal
1. sql-migrations reads every T-SQL statement of a batch, with or without `;`, inside transactions, `TRY`, `IF` and `EXEC` literals, each with its own line.
2. Both SQL layers use one line-start splitter.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The splitter moved from the seed layer to `src/sql/statements.ts` and also knows `CREATE`, and `ALTER`/`DROP` followed by an object kind, so an `ALTER TABLE` action on its own line does not split.
- `splitStatements` itself stays as it is: the seed layer needs an `IF NOT EXISTS (...)` guard and its statement in one piece.

## Progress
- [x] Shared splitter; sql-migrations applies it to every statement and nested body
- [x] Tests: 7 cases, all fail without the fix; one of them pins what must not be split
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
