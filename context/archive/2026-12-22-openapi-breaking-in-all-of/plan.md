# Plan: openapi-breaking-in-all-of

Input: change.md. Complexity: small.

## Goal
1. A change that oasdiff rates breaking by itself is `breaking` inside an `allOf` too.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `--flatten-allof` is not passed instead: with `additionalProperties: false` on the branches it merges them into an empty schema and hides the change.
- The checks oasdiff rates as a warning by themselves keep `needs-action`; a test compares the list with the real oasdiff, so a new oasdiff version cannot drift from it unseen.

## Progress
- [x] Class by disclaimer, README
- [x] Tests: 2 with the real oasdiff, both fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
