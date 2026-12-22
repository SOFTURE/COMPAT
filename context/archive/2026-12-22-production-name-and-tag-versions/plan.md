# Plan: production-name-and-tag-versions

Input: change.md. Complexity: small.

## Goal
1. `prod` or `production` as a word wins; `preprod` and `non-production` never do.
2. A version starts a word; a number inside a word counts only when there is no other.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- One helper answers whether a deployment is live, for the resolver and for `init`.

## Progress
- [x] Ranking, version pattern, shared helper
- [x] Tests: 4 fail without the fix, plus 10 cases of the ranking
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
