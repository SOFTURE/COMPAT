# Plan: sql-reader-gaps-round-six

Input: change.md. Complexity: small.

## Goal
1. A drizzle `--> statement-breakpoint` ends a statement that has no `;`.
2. A C# verbatim string with doubled quotes no longer hides the code after it.
3. Seed rows with an apostrophe or a parenthesis in a dollar quote are compared row by row, and the body of a T-SQL procedure is not read as writes of the seed.
4. A T-SQL computed column needs no parentheses, and `UPDATE o ... FROM dbo.Orders o` or `DELETE o ...` names the table behind the alias.
5. The README says that `CREATE OR REPLACE`, `CREATE OR ALTER` and `ALTER` of a view, function or procedure give no finding for the new definition.
6. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Redefinitions in place are documented, not reported: replacing trigger and helper functions is ordinary, and a finding for each would be noise.
- An `accept` entry that named the alias of a T-SQL `UPDATE` or `DELETE` must name the table now.

## Progress
- [x] Code changes
- [x] README
- [x] Tests: 17, of which 13 fail without the fix and 4 pin what stays as it was
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
