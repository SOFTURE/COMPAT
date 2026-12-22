# Plan: sql-moved-migrations-are-old

Input: change.md. Complexity: small.

## Goal
1. Nothing that the base's migrations leave behind is called new because its file moved, was renamed, squashed or got another id.
2. The old statements of a moved file give no finding of their own.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A migration counts as moved when its name and its content are the same; the name is the file name of Flyway and Evolve, otherwise the path from the last part with a digit, because `migration.sql` alone names nothing.
- A moved migration keeps one `migration-removed` (`needs-action`) with a message of its own: a tool that knows migrations by their path may run it again.
- Base migrations in folders that the revision merged into the source are read too, also when the source had files before.
- Columns get the check against the base that tables, objects and defaults had: a column that the base left behind keeps its class, whichever statement adds it again.
- A renamed or squashed file is not paired; its old statements still count as new ones, as before, and changes of columns that the base left behind now keep their class.

## Progress
- [x] Pairing of moved files, folders merged into a source, columns of the base
- [x] Tests: a table of 16 kinds of objects and 7 ways to change the files, the EF script on its own; 11 tests fail without the fix
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
