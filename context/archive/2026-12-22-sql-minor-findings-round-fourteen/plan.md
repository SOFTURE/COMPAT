# Plan: sql-minor-findings-round-fourteen

Input: change.md. Complexity: small.

## Goal
1. A migration file that moved into the source from another folder is no writer of a table outside the migrations.
2. A view and a materialized view that take each other's name give `object-redefined`; one that is gone for good, or gives way to a table, stays `drop-object`.
3. A column that a migration from outside the source may have made keeps its class under the next name too.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Only files that moved into the source are left out of the search for writers: another script in the folder they came from, such as a seed, still counts.
- The names that older objects lost use the same key as the definitions, so dropping or renaming the materialized view that took the name of an old view is reported.

## Progress
- [x] The three fixes
- [x] Tests: 8 fail without the fixes; the others pin a view that gives way to a table or to a materialized view of another schema
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
