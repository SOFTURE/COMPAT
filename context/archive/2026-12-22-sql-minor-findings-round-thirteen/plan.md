# Plan: sql-minor-findings-round-thirteen

Input: change.md. Complexity: small.

## Goal
1. Rows that a seed no longer has are `row-deleted` for every table that its `TRUNCATE` names.
2. The message of a moved migration names the check for a folder of later changes.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A `TRUNCATE` of several tables is read as one statement per table with the options of the whole, so adding a table to the list reports only that table.
- A name in the list that cannot be read is an `unreadable-write`; the others are still read.
- A migration that moved inside one source keeps its class (`needs-action`), as the README says.

## Progress
- [x] List of tables of `TRUNCATE`, message
- [x] Tests: 5 fail without the fix
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
