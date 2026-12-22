# Plan: bump-softure-skills-0-50-1

Input: change.md. Complexity: trivial (one devDependency, two pinned versions, generated files).

## Goal
1. `@softure-ai/skills` resolves to 0.50.1 and the installer updates its block in `AGENTS.md`;
2. both workflow pins (`roadmap-sync.yml`, `ci.yml` `context-doctor`) name 0.50.1;
3. `npx softure-skills state` rewrites `context/state.json`, then `npx softure-skills doctor --fix --write` leaves
   no failure; `doctor` and `doctor --audit` are clean;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- The 0.50.0 and 0.50.1 steps go in one change: the project was still on 0.49.0, as the issue allows.
- No new tests: the bump changes no project code.

## Progress
- [x] Installer run with 0.50.1: `AGENTS.md` block updated (reports off, release entries)
- [x] `state`: `context/state.json` moves to `schema_version` 5 with `release_pending: null`
- [x] `doctor --fix --write`: 0 edits, 0 failures remain; `doctor` exit 0 (contract OK); `doctor --audit` exit 0
- [x] Gates: typecheck, lint, test (3551 passed, 199 skipped), build, test:pack (5 passed); language scan of the diff
