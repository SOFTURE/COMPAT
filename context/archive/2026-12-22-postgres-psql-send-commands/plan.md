# Plan: postgres-psql-send-commands

Input: change.md. Complexity: small.

## Goal
1. A psql command that sends the query ends the statement like `;`, on the line of the query or on its own.
2. What `\gexec` runs is read like dynamic SQL, in migrations and in seeds.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The command becomes a `;` followed by blanks, as drizzle's statement breakpoint does, so offsets and lines stay true.
- Only the select list builds the text, so names in `FROM` and `WHERE` are not read as SQL.
- The statement before `\gexec` is still read itself, because psql runs it too.

## Progress
- [x] Scanner, reader of the query's rows, README
- [x] Tests: 7, all fail without the fix; the old and the new build differ on generated scripts only where one of these commands stands
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
