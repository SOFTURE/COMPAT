# Plan: moved-contracts-by-type

Input: change.md. Complexity: small.

## Goal
1. A move that changes no contract gives no finding, and no more or worse findings than with both globs listed.
2. A break that comes with the move is a finding or is named in a note.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Types are paired, not files: by full name or URN among all gone `.cs` files; else by simple name when it is the only one and half of the wire is the same, or one property in a file and folder of the same name.
- Equal copies count once; of different ones the best placed is compared (then the one with the most properties) and a note names the others.
- A compared type brings the gone types that it is written with, because they are on the wire; any other gone type is only named, so a message renamed with the move is a note where it was `message-renamed` before.
- Files named like `GlobalUsings.cs` count for a moved source at both refs, also outside its globs and also when they stay.
- A contract that cannot be read at the base still fails the layer, as without a move.

## Progress
- [x] Types paired; reading of the contracts moved to its own file
- [x] Tests: 21 fail without the fix, a table of moves each with and without one break; the others pin what already held
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
