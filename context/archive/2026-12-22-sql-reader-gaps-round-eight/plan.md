# Plan: sql-reader-gaps-round-eight

Input: change.md. Complexity: small.

## Goal
1. Dynamic SQL that shows a known statement next to an unknown one gives both findings; a dollar-quoted `format` template is read.
2. A function or procedure that the new migrations define and then run or drop for good is `unreadable-sql` when its body holds a statement that is not `safe`.
3. A seed `MERGE` is read in linear time; seed findings name the table behind a T-SQL alias and do not speak of old builds for temp tables.
4. `DO '...'` is reported, and a `-- migrate:down` marker with options is read in a file with CRLF line ends.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The body of a routine is classified after all new migrations, so one that changes only what they created gives nothing.
- A routine that is only defined, used by a trigger, or defined again after its drop gives nothing.
- `SET` and `USE` in dynamic SQL are harmless.
- Writes to temp tables in a seed stay `needs-action` with a neutral message, because their rows may reach real tables.
- An `accept` entry of a seed that named the alias of a T-SQL `UPDATE` or `DELETE` must name the table now.

## Progress
- [x] Dynamic SQL, routines, seed reader and messages, `DO` strings, down marker
- [x] README
- [x] Tests for each point; they fail without the fix
- [x] Gates: typecheck, lint, test (the whole suite, with a real oasdiff); language scan of the diff (no hits)
