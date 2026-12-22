# Plan: openapi-copies-in-the-checkout

Input: change.md. Complexity: small.

## Goal
1. The layer does not follow a link in the ref when it writes its copies.
2. An export command does not run when its output would land outside the checkout.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The copies stay next to the specs, because the specs may refer to other files; they get a random name and are only created, never written over.
- A path that does not exist is `absent` only when its folder is inside the checkout and it is no link; a link to nothing is an error.

## Progress
- [x] Names and write mode of the copies, check of missing paths
- [x] Tests: 3, all fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
