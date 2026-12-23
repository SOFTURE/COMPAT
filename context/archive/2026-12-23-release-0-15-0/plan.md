# Plan: release-0-15-0

Input: change.md. Complexity: trivial (version bump).

## Goal
1. `package.json` and `package-lock.json` carry 0.15.0;
2. `README.md` and `action.yml` name `v0.15.0` where they named `v0.14.2`;
3. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`;
4. after the merge, `release.yml` publishes 0.15.0 to npm and creates the GitHub Release `v0.15.0`, whose body
   gets the upgrade notes from the pull request (new findings, changed finding ids, `accept` entries to review).

## Decisions (auto)
- Minor, not patch: verdicts and finding ids changed (`const` is reported as `enum`, new ids `unreadable-sql`,
  `base-migrations-missing`, `response-body-enum-value-added`), so a run that passed on 0.14.2 can fail on 0.15.0.
- Upgrade notes go into the GitHub Release body after the publish (REST edit of the release), not into
  `release.yml`: the simplest path, no workflow change.

## Progress
- [x] `npm version 0.15.0 --no-git-tag-version`; README and action.yml references updated
- [x] Gates: typecheck, lint, test (3551 passed), build, test:pack (5 passed), doctor; language scan of the diff (no hits)
