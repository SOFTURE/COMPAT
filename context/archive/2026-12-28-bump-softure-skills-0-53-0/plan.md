# Plan: bump-softure-skills-0-53-0

Input: change.md. Complexity: trivial (one devDependency, two pinned commands, generated files).

## Goal
1. `@softure-ai/skills` resolves to 0.53.0 and the installer has run, so `AGENTS.md` carries the Performance block;
2. `roadmap-sync.yml` and the `context-doctor` job pin 0.53.0;
3. `npx --no softure-skills state`, then `npx --no softure-skills doctor` exits 0;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.
- `context/state.json` is committed only if `state` changes it.

## Progress
- [x] Installer run with 0.53.0: the Performance block added to `AGENTS.md`, nothing else in it changed
- [x] Both workflow pins moved to 0.53.0
- [x] `state` run: `context/state.json` came out identical (its owner queue is empty, so it held no HTML comments)
- [x] `doctor` exit 0 (contract OK); `doctor --audit` exit 0
- [x] Gates: typecheck, lint, test (3552 passed, 200 skipped), build, test:pack (5 passed)
