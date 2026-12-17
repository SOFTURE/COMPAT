# Plan: bump-softure-packages-2026-12-17

Input: change.md. Complexity: trivial (one transitive devDependency, lockfile only).

## Goal
1. `vite` resolves to 8.3.7 in the lockfile and `node_modules`; `package.json` is unchanged;
2. `npx softure-skills doctor --audit` exits 0 (no high or critical advisory) and `npx softure-skills doctor` exits 0;
3. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- Lowest fixed version (8.3.7), not `npm audit fix` (which moves to 8.4.4): the lockfile was resolved once with a
  temporary `overrides` entry `vite: 8.3.7`, then the override was removed and `npm install` kept 8.3.7, since it
  satisfies vitest's range. Its own transitive deps (rolldown 1.2.19, postcss 8.5.35, ...) moved with it.
- No new tests: the bump changes no project code; vite is used only by the test runner.

## Progress
- [x] `doctor --audit` before: FAIL vite critical (8.3.3, GHSA-p4f5-76q4-ffq7); after: exit 0, `npm audit` 0 vulnerabilities
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped), build, test:pack (4 passed); `doctor` exit 0; language scan of the diff (no hits)
- [x] `context-doctor` check run on master head 175c580: success
