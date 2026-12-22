# Plan: sql-reader-gaps-round-eleven

Input: change.md. Complexity: small.

## Goal
1. Each of these statements gets the finding that its plain form gets.
2. The discovery pattern of `init` and the README captures every C# name.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `ALTER FOREIGN TABLE` follows the rules of `ALTER TABLE`; changes of a foreign table that the release creates give no finding.
- `EXCLUDE` starts a constraint only before `(` or `USING`.
- `SET SCHEMA` of a sequence is `unreadable-sql`, like its rename.
- The message about an action that no rule judges names quoted columns too.
- The escapes `\n`, `\r` and `\t` of a Postgres `E'...'` in dynamic SQL are read; T-SQL `CHAR(13)` stays an unknown part.

## Progress
- [x] The readers, the pattern of `init`
- [x] Tests: 15 fail without the fix
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
