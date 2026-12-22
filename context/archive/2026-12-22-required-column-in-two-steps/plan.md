# Plan: required-column-in-two-steps

Input: change.md. Complexity: small.

## Goal
1. A column that ends NOT NULL without a default is `add-required-column`, with both statements as evidence.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The column's end state decides: a default set again, a dropped NOT NULL or a dropped column keeps it safe.
- In T-SQL the default is recognised by the constraint name in the column definition; a default without a name can only be dropped by dynamic SQL and is not followed.
- The Postgres `drop-default` finding stays next to it.

## Progress
- [x] Reader of defaults, tracking of added columns
- [x] Tests: 11, of which 4 fail without the fix and 7 pin what stays safe
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
