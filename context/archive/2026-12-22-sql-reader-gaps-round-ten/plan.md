# Plan: sql-reader-gaps-round-ten

Input: change.md. Complexity: small.

## Goal
1. Literals with only `+` or `||` between them read as one text.
2. psql's `\gexec` runs every column of every select list, without its name.
3. A line that runs another file does not pass silently.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `\i`, `\ir`, their long forms and sqlcmd's `:r` are `unreadable-sql` with the file as the object, so an accept entry can name it; the file is not followed.
- In a seed an included file gives no finding: `files` lists what is compared.
- `ALTER DOMAIN ... SET NOT NULL` and `ADD` are `add-constraint` (`needs-action`), because the script does not show which columns use the domain.
- Dynamic SQL of a seed that starts with `SELECT setval(`, `SET`, `ANALYZE`, `VACUUM`, `REFRESH` or `REINDEX` is harmless only when no word of a write stands in it.
- Left: a `\gexec` on the line after a `;`, `\bind` before `\gexec`, and SQL-standard function bodies (`BEGIN ATOMIC`), which need the splitter to follow nested blocks.

## Progress
- [x] The readers
- [x] Tests: 10 fail without the fix
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
