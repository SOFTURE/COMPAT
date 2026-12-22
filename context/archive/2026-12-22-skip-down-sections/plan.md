# Plan: skip-down-sections

Input: change.md. Complexity: small.

## Goal
1. What follows `-- migrate:down` or `-- +goose Down` is not read, up to the next up marker.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Only the markers of dbmate and goose; the marker of node-pg-migrate could not be confirmed offline and is left out.
- The lines are blanked, so line numbers stay true. The base is read the same way.

## Progress
- [x] Section reader for folder sources
- [x] Tests: 1 with both formats, line numbers and CRLF; it fails without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
