# Plan: client-usage-round-five-minors

Input: change.md. Complexity: small.

## Goal
1. A hole that no parameter of a function fills (`/api/${VERSION}/pets`) may stand for a literal segment of the spec; `/pets/${id}` never counts as `/pets/mine`.
2. `GET /` counts as called where a request names it.
3. An argument behind a spread is never taken for the body.
4. An attribute of a template that branches on an enum counts as a branch.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A parameter reaches a hole directly, through a variable declared in the function or from a loop; anything else counts as a constant, which keeps the operation called.
- `returnedBy` of the error codes matches such a path too.
- A `/` that only joins or splits strings is no path.
- The attribute rule holds for every file that is no script; text and media types in it do not count.

## Progress
- [x] Constant holes, root path, spread arguments, template attributes
- [x] Tests: 20 fail without the fix; the others guard against new false alarms
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
