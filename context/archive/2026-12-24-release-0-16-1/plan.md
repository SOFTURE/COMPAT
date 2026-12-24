# Plan: release-0-16-1

Input: change.md. Complexity: trivial (version bump).

## Goal
1. `package.json` and `package-lock.json` carry 0.16.1;
2. `README.md` and `action.yml` name `v0.16.1` where they named `v0.16.0`;
3. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`;
4. after the merge, `release.yml` publishes 0.16.1 to npm and GitHub Packages and creates the GitHub Release `v0.16.1`.

## Decisions (auto)
- Patch: a speed-up with no change to findings, config or output.

## Progress
- [x] `npm version 0.16.1 --no-git-tag-version`; README and action.yml references updated
- [x] Gates: typecheck, lint, test, build, test:pack; language scan of the diff (no hits)
