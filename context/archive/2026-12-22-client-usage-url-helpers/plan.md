# Plan: client-usage-url-helpers

Input: change.md. Complexity: small.

## Goal
1. A separator, a text that is only looked for and a scheme that is replaced are no unread URL; a real path the reader cannot turn into an operation still fails the layer.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The argument of `startsWith`, `endsWith`, `includes`, `indexOf`, `lastIndexOf` and `split` ends up in no URL. In `replace` only slashes and a scheme without a host count, and a `/` only in place of slashes.
- The `/` that is put in front of a path (`"/" + input`, `[base, input].join("/")`) counts as a separator only when a parameter follows it and every call of the function in the client writes a path that was read, also through a function that passes on its parameter. `send("pets")` therefore still fails the layer: its operation would read as not called.
- The README says that paths are compared from their end, so a prefix that a proxy replaces is not recognised.

## Progress
- [x] `separators.ts` and its use in `findUnreadUrls`
- [x] Tests: 8 fail without the fix; the others pin the paths that are still reported
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
