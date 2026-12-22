# Plan: client-usage-passed-on-hidden-requests

Input: change.md. Complexity: small.

## Goal
1. A request that shows no path in such a file may be any operation.
2. A file that only holds the helper which gets a path refines as before.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Such a file is treated like one that is not there: every class of that client stays.
- A helper whose parameter is named like a path (`path`, `url`, `input`) makes no request of its own.

## Progress
- [x] `isIncomplete` of the read operations, and its use for passed on files
- [x] Tests: one fails without the fix; one pins the helper
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
