# Plan: temp-cleanup-keeps-exit-code

Input: change.md. Complexity: small.

## Goal
1. The exit code is the gate's; a directory left behind is a warning on stderr.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The interrupt handler gets the same treatment.

## Progress
- [x] Both cleanup places
- [x] Tests: 2 (passing and failing gate), both fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
