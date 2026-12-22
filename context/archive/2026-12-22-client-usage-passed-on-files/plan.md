# Plan: client-usage-passed-on-files

Input: change.md. Complexity: small.

## Goal
1. A file that the client passes on never fails the layer.
2. An operation that such a file may request is never proven `not called` or `always sent`; every other operation is refined as before.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The operations of the passed-on files count among the calls of the ref, without a body, so the class stays; the message, the evidence and a layer note name the file.
- A file that is not there may request any operation; `error-codes` then keeps its findings for that client too.
- `export type`, `interface` and `type` declarations count for nothing.
- The files are found by the resolver of imports that the call-site reader already had; the list of file endings is gone.
- In the rollback view such a request counts as made, so a widening is `rollback-risk`.

## Progress
- [x] Passed-on files read into the usage of the ref, the failing check removed
- [x] Tests: 12 fail without the fix, with counterparts that stay `safe`
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
