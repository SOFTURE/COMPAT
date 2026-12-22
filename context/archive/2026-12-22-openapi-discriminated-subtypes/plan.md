# Plan: openapi-discriminated-subtypes

Input: change.md. Complexity: small.

## Goal
1. Derived types are compared wherever the base type is used, in requests and responses.
2. A change of the base type itself is reported once, as before.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Both specs are compared once more as temporary copies in which every use of such a base type is a `oneOf` of its subtypes; only the changes in the subtypes are added, with the spec as evidence but no line.
- A new derived type in a response is `needs-action`, not `breaking`: adding one is an ordinary extension.
- A YAML spec gets a note, because the tool has no YAML parser.

## Progress
- [x] Second comparison, README
- [x] Tests: 3 end-to-end with the real oasdiff; 2 fail without the fix, the third pins that the base type is not reported twice
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
