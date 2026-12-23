# Plan: bump-ci-actions-node24

Input: change.md, research.md. Complexity: trivial (workflow pins, no source code).

## Goal
1. no `actions/*` pin in `.github/workflows/` or `action.yml` runs on Node.js 20; every pin is a full commit SHA with
   its tag in a comment;
2. the publish jobs set `NODE_AUTH_TOKEN` themselves; `action.yml` turns the automatic cache off;
3. every gate in `context/workflow.json` passes locally, plus the PR's CI (`gates`, `action (self-test)`,
   `context-doctor`); the release `validate` job runs on the merge commit.

## Decisions (auto)
- Pins move to the newest major on Node.js 24, not the first one: same effort, fewer bumps later.
- The README examples follow (`checkout@v7`, `setup-node@v7`).
- No new tests: `test/action.test.ts` already checks the action's upload step and the publish jobs' checkout and
  installs.

## Progress
- [x] Pins moved in `ci.yml`, `release.yml`, `action.yml`; SHAs from `git ls-remote`, runtime read from each tag
- [x] setup-node v7 follow-ups: job-level `NODE_AUTH_TOKEN` in the publish jobs, `package-manager-cache: false`
- [x] Gates: typecheck, lint, `test/action.test.ts` (28 passed); full `npm test` 3550 passed, 1 timed out
  (`moved-migrations.test.ts`, "move to a source that had a file", over 60 s on a 4-core container, also alone;
  unrelated to this diff, green on master CI run 51336209556; filed as its own issue)
- [x] Merge path: PR CI (`gates`, `action (self-test)`, `context-doctor`) before the merge; the release `validate` job
  and master CI on the merge commit are read after it (thread report)
