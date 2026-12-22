# Plan: dependencies-conditional-versions

Input: change.md. Complexity: small.

## Goal
1. A changed value of a version that conditions choose is reported with the values of both refs.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The version stays unresolved, as documented; what is compared besides its text are the values its properties may have, whatever their order.
- A property group inside a `<Choose>` counts as conditional: before, the last branch won as if it always applied.

## Progress
- [x] Values of conditional properties compared; `<Choose>` read
- [x] Tests: 3 fail without the fix; the others pin versions that did not change
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
