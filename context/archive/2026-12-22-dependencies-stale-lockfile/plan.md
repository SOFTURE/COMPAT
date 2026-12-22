# Plan: dependencies-stale-lockfile

Input: change.md. Complexity: small.

## Goal
1. A declared version above everything its lockfile holds is compared too, for npm and NuGet.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Both versions stay in the comparison: the tool cannot know whether the pipeline restores in locked mode.

## Progress
- [x] Resolvers
- [x] Test: 1 end-to-end for both ecosystems, fails without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
