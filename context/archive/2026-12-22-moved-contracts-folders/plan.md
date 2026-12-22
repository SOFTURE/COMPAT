# Plan: moved-contracts-folders

Input: change.md. Complexity: small.

## Goal
1. A message of a moved folder is compared with its version at the base.
2. No layer is silent about a source that matches nothing at the base while files of its kind are gone.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Files pair by name, as in `seed`, and need a type in common, because many projects have a `GlobalUsings.cs`.
- The other files of a folder that is gone count as the source's too, so a message that was dropped or renamed with the move is reported.
- A file of the base counts for one source only, and never when another source reads it already.
- `config`, `outbound` and `error-codes` report more in that case, never less, and `dependencies` cannot pair files that are all called `package.json`: a note names the files that are gone and the remedy, both globs.
- A moved spec stays `api-added`; its note names a `command` source, because a `file` source takes one path.
- `client-usage` reads the files of each client ref and fails without them; `persisted-enums`, `seed` and the folders of `sql-migrations` followed moves before, and an EF script has `base-migrations-missing`.

## Progress
- [x] Shared reader of moved files; the copies in `seed` and `sql-migrations` are gone
- [x] Pairs, folders and notes of the message contracts; notes of the other layers
- [x] Tests: 13 fail without the fix; the others pin a first release, a dropped project and overlapping sources
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
