# Plan: core-minor-findings-round-seven

Input: change.md. Complexity: small.

## Goal
1. When the check could not run, an older report comment on the pull request says so instead of showing the verdict of another push.
2. `*` in an accept pattern also matches a line break in a test name.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Without a report no new comment is posted: the failed step and the job summary already say it.

## Progress
- [x] Comment step, pattern
- [x] Tests: 2, both fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
