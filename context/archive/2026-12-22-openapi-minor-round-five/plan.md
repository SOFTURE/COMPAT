# Plan: openapi-minor-round-five

Input: change.md. Complexity: small.

## Goal
1. A `url` source whose answer breaks off fails its own API by name, and the findings of the other APIs stay.
2. A change of a webhook can be accepted.
3. The README says what oasdiff does not compare and which characters a `comment-key` may have.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `servers` and a lost `security: []` are documented, not compared: that would be a new check beside oasdiff.

## Progress
- [x] Code and README
- [x] Tests: 2, both fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
