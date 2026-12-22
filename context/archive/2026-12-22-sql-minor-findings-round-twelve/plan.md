# Plan: sql-minor-findings-round-twelve

Input: change.md. Complexity: small.

## Goal
1. `writers.files` of `**/*` works with the config committed at the base.
2. A seed whose files all moved is compared with the old files.
3. Tables that SQL outside the guards of an EF script creates are old when the base created them.
4. The rename of a constraint in an SSDT table rebuild, a default named after a longer column, a constraint that the base dropped, and rows deleted before they are inserted again get the right finding.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A config of the tool is recognised by its content (`layers.sql-migrations`), so any file name works.
- Seed files are followed only when the base has no file under `files`: one of the same name that the revision no longer has, the best match of folders, never one of two equal ones; notes name the pair.
- An insert after a `DELETE` of the whole table, or of all its ids and nothing else, is `needs-action` instead of `breaking`.

## Progress
- [x] The seven fixes
- [x] Tests: 20 fail without them (some only because the config stands in a shared fixture)
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
