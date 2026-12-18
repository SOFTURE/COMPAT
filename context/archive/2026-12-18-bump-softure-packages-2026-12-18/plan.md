# Plan: bump-softure-packages-2026-12-18

Input: change.md. Complexity: trivial (one devDependency, two pinned versions).

## Goal
1. `@softure-ai/skills` resolves to 0.46.1 (newest on npm); the installer re-run leaves `AGENTS.md` as it is or
   updates its managed block;
2. both workflow pins (`roadmap-sync.yml`, `ci.yml` `context-doctor`) name 0.46.1;
3. `npx softure-skills state` regenerates `context/state.json`; `doctor`, `doctor --audit` and `doctor --sweep` show
   nothing to fix;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- The `ci.yml` doctor pin moves with the others ("every pin of one package moves together"), from 0.45.2.
- No new tests: the bump changes no project code. The 0.46.1 change (queued roadmap files in roadmap-sync) needs no
  adaptation: the project has no queued roadmaps.

## Progress
- [x] Installer re-run with 0.46.1: skills reinstalled, `AGENTS.md` block unchanged; `state` regenerated (no change)
- [x] `doctor` exit 0; `doctor --audit` exit 0 (no high or critical advisory, `npm audit` 0 vulnerabilities);
      `doctor --sweep --json`: 0 entries, 0 incomplete
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
- [x] `context-doctor` check run on master head 0435b1f: success
