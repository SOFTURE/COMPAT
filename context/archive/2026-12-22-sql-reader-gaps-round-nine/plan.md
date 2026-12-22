# Plan: sql-reader-gaps-round-nine

Input: change.md. Complexity: small.

## Goal
1. In T-SQL a line starting with `SELECT` ends a `SET`, `DECLARE` or `PRINT` without `;`, so a table that `SELECT ... INTO` creates there is new.
2. An added column whose type or ending only the database knows is `unreadable-sql`, not `safe`.
3. The basis `migrations-only` does not hold when the `files` of a writer match nothing at the base.
4. A change after an escaped quote of an `E'...'` string of a seed is a changed row.
5. The body of a used Postgres function may be a plain string.
6. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `SELECT` starts a statement only after those three words, because it continues an `INSERT` or a `UNION`.
- A definition that says `NULL`, or that has a default, stays `safe`: the unknown part cannot make old inserts fail. An unknown name after `REFERENCES`, `COLLATE` or `CONSTRAINT` does not count.
- Of several writers of one table, a writer that is found counts first; otherwise one without files leaves the question open.
- The seed layer uses its one scanner of quoted text instead of a second copy.
- The test of a long `MERGE` has 100,000 rows instead of 200,000.

## Progress
- [x] Five fixes, README
- [x] Tests: 12 fail without the fixes; the quadratic reader does not finish 100,000 rows in 65 s, the current one takes about 1 s
- [x] The old and the new build compared on every rule case in 21 rewritten forms and on generated scripts: no difference outside these gaps
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
