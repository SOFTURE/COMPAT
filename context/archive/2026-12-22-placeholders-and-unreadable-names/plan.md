# Plan: placeholders-and-unreadable-names

Input: change.md. Complexity: small.

## Goal
1. `${x}`, `$x$` and `$(x)` are part of a name.
2. A statement of a kind the rules know whose name cannot be read is `unreadable-sql`, never silent.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- In Postgres `$x$.` followed by a name is a placeholder, any other `$x$` a dollar quote.
- `CREATE TABLE` with an unreadable name stays without a finding: it is safe either way.
- `IF EXISTS` and `ONLY` are never taken for the name.

## Progress
- [x] Name pattern, scanner, fallback
- [x] Tests: 22, of which 18 fail without the fix and 4 pin statements that stay silent
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
