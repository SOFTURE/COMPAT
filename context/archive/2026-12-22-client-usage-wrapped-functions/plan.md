# Plan: client-usage-wrapped-functions

Input: change.md. Complexity: small.

## Goal
1. An operation reached through a hook or wrapper of the generated client counts as called; a doubt reads as a reference.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The model lists the operation functions named outside their own declarations and plain import/export lists; there is no call graph, so with a client that wraps every operation in a hook every operation counts as called. That is the careful direction.

## Progress
- [x] Reader and refinement
- [x] Tests: 5, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
