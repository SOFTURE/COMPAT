# Plan: bump-softure-skills-0-51-1

Input: change.md. Complexity: trivial (one devDependency, pinned versions, generated files).

## Goal
1. `@softure-ai/skills` resolves to 0.51.1 and the installer has run;
2. both workflow pins (`roadmap-sync.yml`, `ci.yml` `context-doctor`) name 0.51.1;
3. both places check out with `actions/checkout` v7.0.1, pinned by full commit SHA;
4. `npx --no softure-skills state`, then `npx --no softure-skills doctor` exits 0;
5. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Installer run with 0.51.1: `AGENTS.md` block unchanged; both version pins moved
- [x] `actions/checkout` moved to v7.0.1 in both places; `git ls-remote` confirms tag v7.0.1 is the pinned SHA, and it is
  the pin the installer prints
- [x] `state` run; `doctor` exit 0 (contract OK); `doctor --audit` exit 0
- [x] Gates: typecheck, lint, test (3551 passed, 199 skipped), build, test:pack (5 passed); language scan of the diff
