# Plan: client-usage-cookie-store

Input: change.md. Complexity: small.

## Goal
1. A store that a call returns requests nothing.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The name of the called function decides, as the name of a variable does.

## Progress
- [x] `isStoreCall` reads the callee
- [x] Tests: one fails without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
