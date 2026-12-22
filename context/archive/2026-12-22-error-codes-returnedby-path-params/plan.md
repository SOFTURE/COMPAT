# Plan: error-codes-returnedby-path-params

Input: change.md. Complexity: small.

## Goal
1. `POST /api/carts/{cartId}/items` matches the client path `/api/carts/{}/items`.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A brace group without a comma is a path parameter; one with a comma stays an alternation.
- A suffix match needs a literal segment and is never made from a glob with an alternation.

## Progress
- [x] Matcher
- [x] Tests: 3; 2 fail without the fix, the third guards against matching too much
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
