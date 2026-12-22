# Plan: client-usage-functions-without-semicolons

Input: change.md. Complexity: small.

## Goal
1. Code with and without semicolons gives the same verdict.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The call reader uses the function ends of `declarations.ts` instead of a copy of its own.
- A name with parameters and a `:` where a member can start is a declaration, also in an interface.

## Progress
- [x] Shared end of functions
- [x] Tests: 2 fail without the fix, each with a counterpart that stays unproven
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
