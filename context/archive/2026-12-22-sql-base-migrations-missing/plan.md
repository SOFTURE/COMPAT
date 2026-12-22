# Plan: sql-base-migrations-missing

Input: change.md. Complexity: small.

## Goal
1. A source without a migration at the base never passes the gate silently when a statement is safe only because these migrations create what it changes.
2. The migrations of a moved folder are compared with the ones the base had in the old folder.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- One breaking `base-migrations-missing` finding per source, not one per old migration; it names the number of such statements and the first, and is accepted once with the source's `path` as `migration`.
- Without such a statement (a new database) only a note says that every migration counts as new.
- A moved folder is one that the revision no longer has and that holds a migration with the same path inside it and the same content; a moved EF script is not looked for, the finding covers it.

## Progress
- [x] Second classification that treats nothing as new, and the finding
- [x] Moved folder
- [x] README: rule table, accept entry, explanation
- [x] Tests: 8 in the layer and 1 for the README, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
