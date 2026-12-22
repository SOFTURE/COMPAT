# Plan: sql-edited-repeatable-migrations

Input: change.md. Complexity: small.

## Goal
1. What an edited repeatable migration does gives findings, unless the base's version of the file gives the same one.
2. `migration-modified` stays and says that the deploy runs the file again.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The whole file is classified and the findings of the base's version are taken away, so a new `DROP` before an unchanged `CREATE` is a redefinition, and a view that the file still drops but no longer creates is `drop-object`.
- Findings are compared by rule, message and the text of their statement.
- `migration-modified` stays `needs-action`: a replaced definition gives no finding of its own.
- A column that such a file adds may exist from its last run, so later changes to it keep their class.
- The preconditions command and the base evidence are not used for its explicit ids: production may hold the file's own rows.

## Progress
- [x] Edited repeatable migrations as new ones with their previous version
- [x] README
- [x] Tests: 7, 6 of them fail without the fix
- [x] Gates: typecheck, lint, test (the whole suite, with a real oasdiff); language scan of the diff (no hits)
