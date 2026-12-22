# Plan: openapi-own-command-output

Input: change.md. Complexity: small.

## Goal
1. A config in which two APIs share an output file, or one writes the file another reads, is rejected with exit code 2 and a message that says why.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Rejecting it instead of copying the file away: a copy would break relative `$ref`s.
- Paths are compared normalised, so `./openapi.json` equals `openapi.json`.

## Progress
- [x] Schema rule, README
- [x] Tests: 4 cases; 2 fail without the fix, 2 pin what stays valid
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
