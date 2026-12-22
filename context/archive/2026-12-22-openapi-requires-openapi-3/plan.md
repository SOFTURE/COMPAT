# Plan: openapi-requires-openapi-3

Input: change.md. Complexity: small.

## Goal
1. A resolved spec without a top-level `openapi: 3.x` key fails its API, for every source kind; Swagger 2.0 is named.
2. `init` proposes only OpenAPI 3 files and names the others.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Failing is right: oasdiff reads no schema from Swagger 2.0, so its answer proves nothing. A repository with a Swagger 2.0 spec must export OpenAPI 3.

## Progress
- [x] Check after resolution, `init` filter
- [x] Tests: 4 layer and `init` cases fail without the fix; 11 unit cases of the document check
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
