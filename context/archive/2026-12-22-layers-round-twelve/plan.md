# Plan: layers-round-twelve

Input: change.md. Complexity: small.

## Goal
1. A call is one of a new operation only when it can be no other one.
2. A project that adopts or drops `packages.lock.json` is compared with itself.
3. A URL that the compose file writes out is compared.
4. A client that passes on the requests of an unread file fails the layer.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The exact path, or operations written out that are all new; a glob proves nothing.
- `export ... from` of files with types only does not fail; one that is itself a configured client neither.
- The config finding keeps its id and class; only the text says that the base reads the key elsewhere.

## Progress
- [x] The five fixes, each with a test that fails without it (7 failing cases)
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
