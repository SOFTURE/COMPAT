# Plan: bump-softure-skills-0-47-0

Input: change.md. Complexity: trivial (one devDependency, two pinned versions).

## Goal
1. `@softure-ai/skills` resolves to 0.47.0; the installer re-run leaves `AGENTS.md` as it is or updates its block;
2. both workflow pins (`roadmap-sync.yml`, `ci.yml` `context-doctor`) name 0.47.0;
3. `npx softure-skills state` regenerates `context/state.json`; `doctor` (incl. the new `change-id-reused`
   check), `doctor --audit` and `doctor --sweep` show nothing to fix;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No change-id rename: `context/changes/` holds no open change and the doctor reports no `change-id-reused`.
- No new tests: the bump changes no project code.

## Progress
- [x] Installer re-run with 0.47.0: skills reinstalled, `AGENTS.md` block unchanged; `state` regenerated (no change)
- [x] `doctor` exit 0 (no `change-id-reused`); `doctor --audit` exit 0; `doctor --sweep --json`: 0 entries, 0 incomplete
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
