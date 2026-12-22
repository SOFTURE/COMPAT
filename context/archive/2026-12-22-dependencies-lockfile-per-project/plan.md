# Plan: dependencies-lockfile-per-project

Input: change.md. Complexity: small.

## Goal
1. A lockfile replaces only the declared versions of the project it locks, for npm and NuGet.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- npm: the `package.json` the lockfile installs and resolves; NuGet: the MSBuild files in the lockfile's folder.

## Progress
- [x] Resolvers say which manifest and package they replaced
- [x] Tests: 1 end-to-end and 2 unit tests, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
