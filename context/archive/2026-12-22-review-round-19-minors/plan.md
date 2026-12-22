# Plan: review-round-19-minors

Input: change.md. Complexity: small.

## Goal
1. A note names a new contract of a source that stays when it seems to have moved in.
2. The parameter of an arrow function in `.then` is followed like any other name of the module.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The contract stays `message-added`; the note names its old file and the remedy, both globs.
- Only arrow functions are read; `.then(run)` and `.then(function (m) { ... })` still hand the module on.
- An unread import that ends with the file name of the client still counts as the client, because an alias of a monorepo may lead there.

## Progress
- [x] Note, callback, one helper
- [x] Tests: 3 fail without the fix; the others pin the callbacks that hand the module on and the release without a move
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
