# Plan: bump-softure-skills-0-58-0

Input: change.md. Complexity: trivial (one devDependency, two pinned commands, a generated block).

## Goal
1. `@softure-ai/skills` resolves to 0.58.0 and the installer has run;
2. `roadmap-sync.yml` and the `context-doctor` job pin 0.58.0;
3. `npx --no softure-skills doctor --fix --write` has run and what it removed is committed;
4. no roadmap row is `done` because of a bare `done_code` handoff status;
5. `npx --no softure-skills doctor` exits 0, also with `--base origin/master`, without a baseline;
6. `context/state.json` is not in the pull request;
7. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Installer run with 0.58.0: the rules for later-roadmap numbering and empty queued roadmaps added to `AGENTS.md`
- [x] Both workflow pins moved to 0.58.0
- [x] `doctor --fix --write` run: 0 edits in 0 files (no queued roadmap exists)
- [x] Handoff statuses in `context/archive/` searched: no `done_code`, so no row to correct
- [x] `doctor` and `doctor --base origin/master` exit 0; `context/state.json` not in the diff
- [x] Gates: typecheck, lint, test, build, test:pack all exit 0
