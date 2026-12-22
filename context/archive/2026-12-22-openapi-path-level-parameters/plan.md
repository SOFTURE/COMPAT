# Plan: openapi-path-level-parameters

Input: change.md. Complexity: small.

## Goal
1. A path-level parameter is compared as a parameter of each operation of the path.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The flag is always passed; it also ends the false removal when a parameter moves from an operation to its path.

## Progress
- [x] `--flatten-params`
- [x] Tests: 1 end-to-end with the real oasdiff and the expected arguments; both fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
