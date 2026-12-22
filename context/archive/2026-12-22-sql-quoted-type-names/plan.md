# Plan: sql-quoted-type-names

Input: change.md. Complexity: small.

## Goal
1. A `rowversion` or `timestamp` column of SQL Server is `add-column` however its type is quoted.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The type is read as a name from the start of the definition; keywords are still searched in the text without quoted names.
- The same reading covers a quoted Postgres `"bigserial"`.
- A type of another schema (`[dbo].[timestamp]`) is not the built-in one and stays `add-required-column`.
- The other tests on text without quoted names look for keywords, which cannot be quoted, so they stay.

## Progress
- [x] Type name
- [x] Tests: 5 rule cases, 3 of them fail without the fix
- [x] Gates: typecheck, lint, test (the whole suite, with a real oasdiff); language scan of the diff (no hits)
