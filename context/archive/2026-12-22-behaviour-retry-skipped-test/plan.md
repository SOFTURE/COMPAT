# Plan: behaviour-retry-skipped-test

Input: change.md. Complexity: small.

## Goal
1. Only a pass clears a failure; a skipped rerun leaves the first failure in place.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The README already says that a test passes when it passes in any attempt.

## Progress
- [x] Retry rule
- [x] Test: 1 end-to-end, fails without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
