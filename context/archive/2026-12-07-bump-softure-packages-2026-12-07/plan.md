# Plan: bump-softure-packages-2026-12-07

Input: change.md. Complexity: trivial (one devDependency, one CI pin).

## Goal
1. `@softure-ai/skills` is 0.44.1 in `package.json`, the lockfile and `node_modules` (newest on npm);
2. the CI `context-doctor` job runs `@softure-ai/skills@0.44.1`;
3. `npx softure-skills` and `npx softure-skills state` leave the managed block and `context/state.json` current;
   `npx softure-skills doctor`, `doctor --sweep` (no incomplete entries) and `doctor --audit` exit 0;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## What 0.44.1 changes for this project
| Change | Step for this project |
| --- | --- |
| `context_state.py`: one-line YAML scalars keep `#` inside quotes and cut only a whitespace-led comment | none: the installer and `state` produce no diff in `AGENTS.md` or `context/state.json` |

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Install skills 0.44.1; installer (managed block unchanged), `state` (no diff), `doctor` (exit 0, "context/ contract OK"), `doctor --sweep --json` (0 incomplete), `doctor --audit` (exit 0: no advisory at any level)
- [x] CI doctor pin 0.44.0 -> 0.44.1; `context-doctor` check run on master head feacbf2: success
- [x] Gates: typecheck, lint, test (1364 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
