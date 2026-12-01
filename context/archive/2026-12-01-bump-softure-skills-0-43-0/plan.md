# Plan: bump-softure-skills-0-43-0

Input: change.md. Complexity: trivial (one devDependency, one CI pin, regenerated files).

## Goal
1. `@softure-ai/skills` is 0.43.0 in `package.json`, the lockfile and `node_modules` (newest on npm);
2. the CI `context-doctor` job runs `@softure-ai/skills@0.43.0`;
3. `npx softure-skills` refreshed the managed block; `npx softure-skills state` regenerated `context/state.json`;
   `npx softure-skills doctor` and `doctor --audit` exit 0;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## What 0.43.0 changes for this project
| Change | Step for this project |
| --- | --- |
| Managed block: owner-entry fields are written in `chatLanguage` (third language exception) | installer refreshed `AGENTS.md`; no project code |
| `context/state.json` schema 3 (`chat_language`) | `state` regenerated |

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Install skills 0.43.0; installer (managed block refreshed), `state` (schema 3), `doctor` (exit 0, "context/ contract OK"), `doctor --audit` (exit 0: no high or critical advisory)
- [x] CI doctor pin 0.42.1 -> 0.43.0
- [x] Gates: typecheck, lint, test (1364 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
