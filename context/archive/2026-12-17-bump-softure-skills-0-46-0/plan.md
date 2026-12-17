# Plan: bump-softure-skills-0-46-0

Input: change.md. Complexity: trivial (one devDependency, one pinned version, one config key).

## Goal
1. `@softure-ai/skills` resolves to 0.46.0; the installer (`npx softure-skills`) re-run leaves `AGENTS.md` as it is
   or updates its managed block;
2. `.github/workflows/roadmap-sync.yml` pins 0.46.0 and matches the installer's `"token"` template;
3. `context/workflow.json` carries `worktree.syncPush: "token"`; `npx softure-skills doctor` and `doctor --audit`
   exit 0;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- `syncPush` written explicitly as `"token"` (the default) so the choice is visible in the config; master requires
  no status checks, so no deploy key is needed.
- The existing roadmap-sync workflow already has the `"token"` shape (GITHUB_TOKEN push, then the CI dispatch);
  only its pinned version moves.

## Progress
- [x] Installer re-run with 0.46.0: skills reinstalled, `AGENTS.md` block unchanged
- [x] `doctor` exit 0 (context/ contract OK); `doctor --audit` exit 0 (no high or critical advisory)
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
