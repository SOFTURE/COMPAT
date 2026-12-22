# Plan: behaviour-test-only-config

Input: change.md. Complexity: small.

## Goal
1. A config with `test` alone runs against a stack started outside the tool.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The stack side is always one of the materialized sides.

## Progress
- [x] Used sides
- [x] Test: 1 end-to-end, fails without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
