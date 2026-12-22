# Plan: message-contracts-index-file

Input: change.md. Complexity: small.

## Goal
1. One module per job, with no change in behaviour.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The code is moved as it was; only imports and two exports change.

## Progress
- [x] Moved the index into its own module
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor
