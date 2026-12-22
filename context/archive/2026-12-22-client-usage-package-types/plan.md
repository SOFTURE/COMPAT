# Plan: client-usage-package-types

Input: change.md. Complexity: small.

## Goal
1. A type name that a file imports from an installed package proves nothing in that file, in the types it declares, or where another file passes it on.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The `package.json` files of the client ref tell a package from a path alias or a workspace package, so a type imported through `@acme/api` of the same repository still counts.
- Without a readable manifest every import of a bare name counts as a package; relative paths and the usual aliases (`@/`, `~`, `#`) never do.

## Progress
- [x] Reader of installed packages and external names
- [x] Tests: 12, of which 7 fail without the fix and 5 guard the client's own types
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
