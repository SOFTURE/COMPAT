# Plan: openapi-cross-version-compare

Input: change.md. Complexity: small.

## Goal
1. Specs of different 3.x versions are compared after oasdiff brought them to one version.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The flag is passed only when the declared versions differ, so other comparisons do not change.
- An empty `SOFTURE_COMPAT_OASDIFF` counts as unset (minor finding of the same review).

## Progress
- [x] Version read from the spec, `--auto-upgrade`
- [x] Tests: the false alarm fails without the fix; a property that really stops being nullable is still reported
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
