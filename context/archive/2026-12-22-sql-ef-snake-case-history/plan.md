# Plan: sql-ef-snake-case-history

Input: change.md. Complexity: small.

## Goal
1. A guard on `migration_id`, quoted or not, starts a migration like one on `MigrationId`.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The guard pattern accepts the underscore; no new option.

## Progress
- [x] Guard pattern
- [x] README
- [x] Tests: 2, both fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
