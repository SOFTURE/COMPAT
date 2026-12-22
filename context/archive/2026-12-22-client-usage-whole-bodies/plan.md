# Plan: client-usage-whole-bodies

Input: change.md. Complexity: small.

## Goal
1. A property is proven from the body only when the request sends one parameter of the function, whole and unchanged.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An allow-list of body expressions replaces the search for a name behind `body:`: the parameter, `JSON.stringify` of it, and variables of the function that hold one of these.
- The request is found from its URL, so a `data` of the response is no body; the second argument of `post` counts now.
- `http.post(url, { data: pet })` sends the parameter for one library and wraps it for another, so it proves nothing; `json` counts for clients that import ky or got.

## Progress
- [x] Reader of the request body, shared readers of declarations moved to their own file
- [x] Tests: 12 fail without the fix; the others pin the bodies that are still read
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
