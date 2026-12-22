# Plan: same-commit-warning

Input: change.md. Complexity: small.

## Goal
1. The report and stderr warn when both refs are one commit.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The exit code does not change: after a promotion two environments may well run the same commit.

## Progress
- [x] Warning in both places
- [x] Tests: 2, both fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
