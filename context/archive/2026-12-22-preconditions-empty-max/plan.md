# Plan: preconditions-empty-max

Input: change.md. Complexity: small.

## Goal
1. Only a literal `NULL` means an empty table; an empty max leaves the table unlisted and the finding unresolved.
2. The README script stops with an error when a query fails and quotes every part of a table name.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A script that prints an empty max for a truly empty table now gives `needs-action` instead of `safe`: the two cases cannot be told apart, so the careful reading wins. The README says to print `NULL`.

## Progress
- [x] Parser skips an empty max
- [x] README script: `set -euo pipefail`, `ON_ERROR_STOP`, `coalesce(..., 'NULL')`, quoted names
- [x] Tests: the parser case and 2 tests that run the README script with a stand-in `psql`; all 3 fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
