# Plan: client-usage-returned-paths

Input: change.md. Complexity: small.

## Goal
1. A path that a function returns belongs to the functions that request it, with their method, name and body.
2. The path in a cache key named after a request of the client is no request.
3. A doubt keeps the operation called.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The function that returns the path still counts with every method where the client's own code names it.
- A function that is passed on, renamed, never called by the client or returns the path in another form keeps the old reading.
- A helper that calls another helper is followed; a path added behind the call is part of the path.
- `JSON.stringify(body,)` with a trailing comma, as orval writes it, names the body.

## Progress
- [x] Returned paths, call sites, cache keys
- [x] Tests: 8 fail without the fix; the others pin what still counts as called
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
