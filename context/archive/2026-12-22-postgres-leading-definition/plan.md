# Plan: postgres-leading-definition

Input: change.md. Complexity: small.

## Goal
1. In Postgres a script is always split at top-level `;`, whatever its first statement is; the SQL Server batch rule stays.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The rule that a definition fills its batch is T-SQL only, so it is applied only for `sqlserver`; Postgres bodies are dollar-quoted and already skipped by the scanner.

## Progress
- [x] Condition limited to `sqlserver`
- [x] Tests: 4 splitter cases and 1 classification case; all 5 fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
