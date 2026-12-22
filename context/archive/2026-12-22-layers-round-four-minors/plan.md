# Plan: layers-round-four-minors

Input: change.md. Complexity: small.

## Goal
1. A hook under another name stops the proof; `terms_change` counts as `TermsChange`; an added operation the entry does not name hides no call; a compose key counts in any case and with an unquoted colon; a namespace in front of a declared type is no change.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Enum members compare without case, `_` and `-`.
- A namespace is dropped only when each ref declares one type of that simple name and it is the one written.
- The .NET key identity moves from the outbound to the config layer, which now uses it too.

## Progress
- [x] Code changes and shared text helpers
- [x] Tests: 11 fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
