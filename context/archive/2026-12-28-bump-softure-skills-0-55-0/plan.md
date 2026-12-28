# Plan: bump-softure-skills-0-55-0

Input: change.md. Complexity: trivial (one devDependency, two pinned commands, one checkout option, a generated block).

## Goal
1. `@softure-ai/skills` resolves to 0.55.0 and the installer has run;
2. `roadmap-sync.yml` and the `context-doctor` job pin 0.55.0;
3. the `context-doctor` checkout sets `fetch-depth: 2`, and the doctor reports `ci-doctor-checkout-depth` without it;
4. `context/state.json` is not in the pull request;
5. `npx --no softure-skills doctor` exits 0, also with `--base origin/master`;
6. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.
- Only the `context-doctor` checkout gets the depth: no other job reads the base tip.

## Progress
- [x] Installer run with 0.55.0: only the `fetch-depth: 2` remark added to `AGENTS.md`
- [x] Both workflow pins moved to 0.55.0
- [x] `fetch-depth: 2` on the `context-doctor` checkout: `doctor` exit 1 (`ci-doctor-checkout-depth`) before, 0 after
- [x] `doctor` and `doctor --base origin/master` exit 0; `context/state.json` not in the diff
- [x] Gates: typecheck, lint, test (3552 passed, 200 skipped), build, test:pack (5 passed)
