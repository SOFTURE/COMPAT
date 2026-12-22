# Plan: behaviour-baseline-needs-start

Input: change.md. Complexity: small.

## Goal
1. Such a config is rejected with exit code 2 and a message that says why.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A config error instead of a warning: no result of that setup can be trusted.

## Progress
- [x] Schema rule, README
- [x] Tests: 1, fails without the fix; two end-to-end tests of the baseline now start a stack, as the rule asks, with the same assertions
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
