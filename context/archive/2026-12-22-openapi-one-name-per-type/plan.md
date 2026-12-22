# Plan: openapi-one-name-per-type

Input: change.md. Complexity: small.

## Goal
1. A type has one name, or two when some places allow `null`, however many places use it.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A schema that is only a reference with `nullable`, a title or a description is read as that reference; `default`, `readOnly` and every other word keep it a type of its own.
- Inline schemas that are written alike share a name, which covers arrays and maps too.

## Progress
- [x] Keys of the types
- [x] Tests: 5 count the names of a cyclic spec and fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
