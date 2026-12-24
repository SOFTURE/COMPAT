# Plan: bump-softure-skills-0-52-0

Input: change.md. Complexity: trivial (one devDependency, two pinned commands, generated files).

## Goal
1. `@softure-ai/skills` resolves to 0.52.0 and the installer has run;
2. `roadmap-sync.yml` and the `context-doctor` job run `npx --yes --ignore-scripts --package @softure-ai/skills@0.52.0`,
   without the `npm_config_ignore_scripts` variable;
3. `npx --no softure-skills state`, then `npx --no softure-skills doctor` exits 0 with no `archive-handoff-missing`;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Installer run with 0.52.0: one line of the `AGENTS.md` block changed (the documented CI command)
- [x] Both workflow commands moved to `--ignore-scripts` and 0.52.0; their `env:` lines removed
- [x] `state` run; `doctor` exit 0 (contract OK, no `archive-handoff-missing`); `doctor --audit` exit 0
- [x] Gates: typecheck, lint, test (3552 passed, 200 skipped), build, test:pack (5 passed); language scan of the diff
