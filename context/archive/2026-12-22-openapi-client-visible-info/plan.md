# Plan: openapi-client-visible-info

Input: change.md. Complexity: small.

## Goal
1. Both are `needs-action`.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `needs-action`, not `breaking`: retiring a deprecated endpoint stays possible under the default gate, but the report says it, and `client-usage` turns it `safe` when no live client calls it.
- `response-optional-property-removed` stays `safe`, as the README documents for oasdiff's info level.

## Progress
- [x] Ids and class
- [x] Tests: 7 cases; 5 fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
