# Plan: bump-softure-skills-0-56-0

Input: change.md. Complexity: trivial (one devDependency, two pinned commands, a generated block).

## Goal
1. `@softure-ai/skills` resolves to 0.56.0 and the installer has run;
2. `roadmap-sync.yml` and the `context-doctor` job pin 0.56.0;
3. `npx --no softure-skills doctor` exits 0, also with `--base origin/master`, without a baseline;
4. `context/state.json` is not in the pull request;
5. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Installer run with 0.56.0: only the queued-roadmap folder rule added to `AGENTS.md`
- [x] Both workflow pins moved to 0.56.0
- [x] `doctor` and `doctor --base origin/master` exit 0; `context/state.json` not in the diff
- [x] Gates: typecheck, lint, test (3552 passed, 200 skipped), build, test:pack (5 passed)
