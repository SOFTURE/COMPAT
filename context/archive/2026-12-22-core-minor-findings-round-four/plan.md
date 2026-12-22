# Plan: core-minor-findings-round-four

Input: change.md. Complexity: small.

## Goal
1. A CLI that never ran is exit code 2 in the action, and two checks in one job keep their reports apart.
2. A folder of the tree that cannot be read fails the layer only when a results glob names it.
3. `latest-tag` without a pattern picks the newest plain version tag; a lone carriage return ends a line in the report.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `latest-tag` ranks only tags like `1.2` or `v1.2` by number; when there is none, git's order decides as before (`app-1.10.0`).

## Progress
- [x] Code and README
- [x] Tests: 6; all fail without the fix (the unreadable folder needs a user other than root: it was run as one, and CI runs as one)
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
