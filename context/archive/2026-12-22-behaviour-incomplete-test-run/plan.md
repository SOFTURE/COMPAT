# Plan: behaviour-incomplete-test-run

Input: change.md. Complexity: small.

## Goal
1. A non-zero exit that no failed test explains fails the layer, in every attempt and in the baseline cycle.
2. Skipped tests do not count as tests that ran.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Results in which every test was skipped fail the layer: nothing ran.

## Progress
- [x] Rule per attempt, skipped count
- [x] Tests: 6; 5 fail without the fix, 1 pins that failed tests still explain the exit
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
