# Plan: release-0-16-0

Input: change.md. Complexity: trivial (version bump).

## Goal
1. `package.json` and `package-lock.json` carry 0.16.0;
2. `README.md` and `action.yml` name `v0.16.0` where they named `v0.15.0`;
3. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`;
4. after the merge, `release.yml` publishes 0.16.0 to npm and GitHub Packages and creates the GitHub Release
   `v0.16.0`; the upgrade notes live in the pull request body.

## Decisions (auto)
- Minor, not patch: oasdiff 1.46 adds breaking checks and changes finding texts, so a run that passed on 0.15.0 can
  fail on 0.16.0.
- First release whose publish jobs run on setup-node v7; the run is watched and any failure is fixed forward.

## Progress
- [x] `npm version 0.16.0 --no-git-tag-version`; README and action.yml references updated
- [x] Gates: typecheck, lint, test (3551 passed, 200 skipped without a local oasdiff; CI runs them with the real oasdiff 1.46), build, test:pack (5 passed); language scan of the diff (no hits)
