# Plan: bump-softure-skills-0-49-0

Input: change.md. Complexity: trivial (one devDependency, two pinned versions).

## Goal
1. `@softure-ai/skills` resolves to 0.49.0; the installer re-run leaves `AGENTS.md` as it is or updates its block;
2. both workflow pins (`roadmap-sync.yml`, `ci.yml` `context-doctor`) name 0.49.0;
3. `npx softure-skills doctor --fix --write` settles every stale `carried` row and refreshes `context/state.json`;
   `doctor` (incl. `carried-target-unknown`, `carried-target-settled`) and `doctor --audit` show nothing to fix;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No carried row to settle or fix: the project works from issues (`autonomy.source: "issues"`), `context/foundation/`
  holds no roadmap and no `carried` row, so `doctor --fix --write` makes no edit.
- No new tests: the bump changes no project code.

## Progress
- [x] Installer re-run with 0.49.0: skills reinstalled, `AGENTS.md` block unchanged
- [x] `doctor --fix --write`: 0 edits, 0 failures remain; `doctor` exit 0 (contract OK); `doctor --audit` exit 0
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
