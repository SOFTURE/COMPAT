# Plan: bump-softure-skills-0-51-0

Input: change.md. Complexity: trivial (one devDependency, two pinned versions, generated files).

## Goal
1. `@softure-ai/skills` resolves to 0.51.0 and the installer updates its block in `AGENTS.md`;
2. both workflow pins (`roadmap-sync.yml`, `ci.yml` `context-doctor`) name 0.51.0;
3. `npx --no softure-skills state`, then `npx --no softure-skills doctor` exits 0;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Installer run with 0.51.0: `AGENTS.md` block updated (`npx --no` and pinned `npx --package` command forms)
- [x] `state`: `context/state.json` unchanged; `doctor` exit 0 (contract OK, `migrations` is `null`); `doctor --audit` exit 0
- [x] Both workflow pins moved; `actions/checkout` was already pinned to the v4.4.0 SHA in every workflow
- [x] No bare `npx softure-skills` call left in the project's own documents, scripts or workflows
- [x] Gates: typecheck, lint, test (3551 passed, 199 skipped), build, test:pack (5 passed); language scan of the diff
