# Plan: bump-softure-skills-0-59-0

Input: change.md. Complexity: trivial (one devDependency, pinned commands, a generated block, a generated workflow).

## Goal
1. `@softure-ai/skills` resolves to 0.59.0 and the installer has run;
2. `roadmap-sync.yml` and the `context-doctor` job pin 0.59.0;
3. `ci-usage.yml` is the workflow the installer prints, and the report runs;
4. every queued roadmap carries a CI estimate;
5. `npx --no softure-skills doctor` exits 0, also with `--base origin/master`;
6. `context/state.json` is not in the pull request;
7. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- **Replace, not add a second report:** the old `ci-usage.yml` said to replace it and `scripts/measure-ci-usage.ts`
  once the package ships a report. Lost with the script: a free choice of window and the minutes per trigger.
- **`ciUsage.monthMinutes` is 886, not the default 2000:** cockpit issue #252 asks for a threshold lowered to the level
  after the savings, and #258 derives 200 minutes per 7 days; 200 x 31 / 7 = 886. The last 7 days ran at a pace of
  1103 because of the roadmap's own pull requests, so the first report is expected to be red and to open its issue.
- No new tests: the bump changes no project code.

## Progress
- [x] Installer run with 0.59.0: the rule on stating a roadmap's CI estimate added to `AGENTS.md`
- [x] Both workflow pins moved to 0.59.0
- [x] `ci-usage.yml` replaced by the printed workflow; the own script and its test removed
- [x] `softure-skills ci-usage` run locally: 249 min in the last 7 days, 149 this month; above the threshold of 886 at the 7-day pace
- [x] Queued roadmaps: none exist (`ci-usage` is the active one, all items done), so there is no estimate to write
- [x] `doctor` and `doctor --base origin/master` exit 0; `context/state.json` not in the diff
- [x] Gates: typecheck, lint, test, build, test:pack all exit 0
