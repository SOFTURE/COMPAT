# Plan: client-usage-glued-query-strings

Input: change.md. Complexity: small.

## Goal
1. A call whose path ends in a glued hole counts for the path without the hole too, also for error-codes `returnedBy`.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Only the client path is read both ways; the spec path stays as written.
- Literal text around a hole is lower-cased like any other segment.

## Progress
- [x] Path variants
- [x] Tests: 9 cases, of which 7 fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
