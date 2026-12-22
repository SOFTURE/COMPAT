# Plan: client-usage-type-arguments

Input: change.md. Complexity: small.

## Goal
1. An arrow function without braces is read to its end past the type arguments of a call.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `<` opens type arguments when its `>` stands in front of a `(`, as TypeScript decides it; otherwise it compares.

## Progress
- [x] End of an expression
- [x] Tests: 3, of which 2 fail without the fix and 1 guards a comparison
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
