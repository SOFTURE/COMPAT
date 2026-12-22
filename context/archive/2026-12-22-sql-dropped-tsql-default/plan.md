# Plan: sql-dropped-tsql-default

Input: change.md. Complexity: small.

## Goal
1. A named T-SQL default that an older column loses for good is `drop-default`.
2. Scripts that replace the default, or change the column anyway, keep the findings they had.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A constraint counts as a default when the base's migrations define it as one, or when its name starts with `DF_`; other dropped constraints stay silent, because dropping them relaxes the table.
- A new default for the column, or a change, rename or drop of it in the same release, settles the drop; so does the drop of the table.
- When only the `DF_` name is known, the column is matched by the end of the name, or by the first letters that SQL Server puts into a generated name; without a match the drop is reported on the table.
- A drop whose constraint name the script does not show (the block that EF Core writes) stays as it was.

## Progress
- [x] Tracker of named defaults over the base and the release
- [x] Tests: 11 fail without the report; the others pin what stays silent
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
