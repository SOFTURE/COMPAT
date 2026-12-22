# Plan: layers-reader-hardening-shared-text

Input: change.md. Complexity: small.

## Goal
1. URL credentials never reach a finding or an error; scans are linear; an unreadable pnpm string is an error value.
2. One copy of `createLineLocator`, `getLineAt`, `compareText`, `escapeRegExp` and `getTemplateParts`; the unused `composeQueues` is gone.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Large-input tests have no time threshold: a quadratic scan runs past the test timeout.
- The linear compose patterns were compared with the old ones on 600,000 random lines.

## Progress
- [x] Readers, shared module
- [x] Tests: small and large inputs, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
