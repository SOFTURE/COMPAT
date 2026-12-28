# Plan: bump-softure-skills-0-54-0

Input: change.md. Complexity: trivial (one devDependency, two pinned commands, a generated block).

## Goal
1. `@softure-ai/skills` resolves to 0.54.0 and the installer has run;
2. `roadmap-sync.yml` and the `context-doctor` job pin 0.54.0;
3. `npx --no softure-skills state` is only a check: `context/state.json` is not in the pull request;
4. `npx --no softure-skills doctor --base origin/master` exits 0;
5. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.
- `context-doctor` keeps its shallow checkout: the doctor reads the base from the merge commit or fetches it itself.

## Progress
- [x] Installer run with 0.54.0: only the `state-written-on-branch` rule added to `AGENTS.md`
- [x] Both workflow pins moved to 0.54.0
- [x] `state` run: `context/state.json` restored from `origin/master`, not in the diff
- [x] `doctor --base origin/master` exit 0 (contract OK); `doctor --audit` exit 0
- [x] Gates: typecheck, lint, test (3552 passed, 200 skipped), build, test:pack (5 passed)
