# Plan: sql-review-minor-findings

Input: change.md. Complexity: small.

## Goal
1. An identity restart no longer hides other actions of the same `ALTER TABLE`; a schema dropped with `CASCADE` is not a redefinition.
2. The seed layer compares Postgres dollar-quoted text as written.
3. The README says which sources report `migration-modified` and which columns `insert-explicit-id` looks at.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An `ALTER TABLE` with a restart and other actions no longer counts as a sequence reset: the finding stays `needs-action`, the careful direction.
- Left as they are, documented or contrived: a plain accept of a proven collision, a removed enum member whose number needs a compiler (`needs-action` per the README), the history-table word test in EF scripts, stack depth on 20,000 nested enum expressions (fails closed).

## Progress
- [x] Code and README changes
- [x] Tests: 3, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
