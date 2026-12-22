# Plan: review-round-17-minors

Input: change.md. Complexity: small.

## Goal
1. The report writes a whole number of a body enum as the spec does.
2. The README names the limit of cache keys.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Only the text of `response-body-enum-value-added` changes; a string value such as `2.00` stays as it is, and so do the lines of an `--err-ignore` file, which oasdiff reads.
- A default `queryFn` stays unread: its keys mostly stand in files that are not the client, so an open request would not see them.

## Progress
- [x] Whole numbers in the text
- [x] Tests: 1 fails without the fix
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
