# Plan: openapi-enum-response-bodies

Input: change.md. Complexity: small.

## Goal
1. A new value of an enum that is a whole response body is `breaking`, reported once per status, and an accept entry can name it.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The finding has an id of its own, `response-body-enum-value-added`, in the wording of the check on properties; it is the only id that is not one of oasdiff.
- It compares the resolved types of the two bodies, so references, wrappers and both notations count; an enum that became a plain string stays as oasdiff rates it.

## Progress
- [x] New values of the enums that are response bodies
- [x] Tests: 5 fail without the fix, 1 pins values that are gone or moved and a body that became nullable
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
