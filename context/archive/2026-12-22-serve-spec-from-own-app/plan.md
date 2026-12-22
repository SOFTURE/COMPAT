# Plan: serve-spec-from-own-app

Input: change.md. Complexity: small.

## Goal
1. The spec comes from the app the check started, or the source fails and says why.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Fixed-port configs stay valid: the address must be free before the app starts, and the two sides take turns on it.
- Every serve source fails when its app has exited by the time the spec answered.

## Progress
- [x] Probe, turns, exit check
- [x] Tests: 3, all fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
