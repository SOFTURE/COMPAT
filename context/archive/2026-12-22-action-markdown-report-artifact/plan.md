# Plan: action-markdown-report-artifact

Input: change.md. Complexity: small.

## Goal
1. The artifact holds the Markdown report too.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- One more path of the upload step; the text of the cut comment stays.

## Progress
- [x] Upload step, README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
