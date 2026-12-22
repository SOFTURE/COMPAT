# Plan: deterministic-timeout-tests

Input: change.md. Complexity: small.

## Goal
1. No outcome of these tests depends on the wall clock; the same outcomes are asserted.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `Date` is faked and moved by the test only after the awaited answer was seen; the source has no test seam.

## Progress
- [x] Tests rewritten
- [x] Under 80 busy processes on 4 cores the old tests failed and the new ones pass
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
