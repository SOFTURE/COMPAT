# Plan: core-minor-findings-round-eight

Input: change.md. Complexity: small.

## Goal
1. Closed `allOf` branches in flow-style YAML are opened for the merged comparison too.
2. A report cut inside the output of a command keeps the note about the cut readable.
3. The README lists what oasdiff does not compare, and says why `retries` is better than a retry option of the test runner.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Closed branches that live in other files stay closed, so such a change can stay `needs-action`: only the main file is copied.

## Progress
- [x] Pattern, comment step, README
- [x] Tests: 2, both fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
