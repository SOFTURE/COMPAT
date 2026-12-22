# Plan: init-quoting-dead-code

Input: change.md. Complexity: small.

## Goal
1. Generated commands work for paths with spaces or shell characters.
2. One copy of each duplicated helper; nothing is parsed that nothing reads.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Plain paths stay unquoted, so the usual output of `init` does not change.

## Progress
- [x] Quoting, shared helpers, removals
- [x] Test: 1, fails without the fix; the refactors are covered by the unchanged suite
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
