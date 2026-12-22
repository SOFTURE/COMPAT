# Plan: behaviour-gone-background-app

Input: change.md. Complexity: small.

## Goal
1. The layer fails when its background app has exited by the time the stack is ready or the tests have ended.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- No check of the port before the start: a `ready` URL may well be a gateway that always answers.

## Progress
- [x] Check after `ready` and after the tests
- [x] Test: 1 end-to-end, fails without the fix; it waits for the exit of the process, not for a time
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
