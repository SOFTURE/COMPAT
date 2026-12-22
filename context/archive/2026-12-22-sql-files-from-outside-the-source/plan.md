# Plan: sql-files-from-outside-the-source

Input: change.md. Complexity: small.

## Goal
1. A file that comes from outside the source gives the findings of a new migration.
2. What such a file creates is never called new for another migration, because production may have run it.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Git does not show whether a folder outside the source was deployed, so both readings are taken: the statements count as new, and what they leave behind as possibly old for the other migrations. Within one file what it creates stays new.
- When the base has no migration at the path of the source, the folder that most files came from is the old place of the source, as before; any further folder is outside it.
- Knowledge that can lower a finding (a column that is old, a default that is gone, the ids that the base inserted) comes only from the migrations of the source itself.
- Another configured source is no evidence that a file ran: its database may be another one. A parked `CREATE TABLE` followed by a `SET NOT NULL` in another new file may need an accept entry.
- A file that `include` left out is found by its name and content too.

## Progress
- [x] Files from outside the source, `PossibleBase`, a note that names the files and their folder
- [x] Tests: 15 fail without the fix (10 ways to keep a file, two sources that exchange one, a source that moves too, three changed expectations)
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
