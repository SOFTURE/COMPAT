# Plan: persisted-enums-pinned-twin

Input: change.md. Complexity: small.

## Goal
1. A pinned enum that is new is `enum-added`, one that is gone is `enum-removed`, and one that moved is compared with its own old declaration.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A file that declares the name at both refs holds another enum; a declaration that cannot be read at the other ref proves nothing.
- Of several files that moved, the one whose path ends most like the pinned one counts; otherwise the error says to narrow `sources`.
- `enum-added` and `enum-removed` name the files that were not compared.
- A pin that matches at neither ref still falls back to the name.

## Progress
- [x] Lookup
- [x] README
- [x] Tests: 8, of which 7 fail without the fix and 1 pins the fallback of an out-of-date pin
- [x] Gates: typecheck, lint, test; language scan of the diff (no hits)
