# Plan: bump-softure-packages-2026-12-05

Input: change.md. Complexity: trivial (one devDependency, one CI pin, regenerated files).

## Goal
1. `@softure-ai/skills` is 0.44.0 in `package.json`, the lockfile and `node_modules` (newest on npm);
2. the CI `context-doctor` job runs `@softure-ai/skills@0.44.0`;
3. `npx softure-skills` refreshed the managed block; `npx softure-skills state` regenerated `context/state.json`;
   `npx softure-skills doctor`, `doctor --sweep` (no incomplete entries) and `doctor --audit` exit 0;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## What 0.44.0 changes for this project
| Change | Step for this project |
| --- | --- |
| Managed block: a post-deploy check the run can do is a run check, never a `## Before the next release` entry | installer refreshed `AGENTS.md`; no project code |
| `context/state.json` schema 4 (`owner_queue_pending`) | `state` regenerated |
| doctor note `owner-entry-before-item` | no owner entries in this project; nothing to do |

## Decisions (auto)
- No new tests: the bump changes no project code.

## Progress
- [x] Install skills 0.44.0; installer (managed block refreshed), `state` (schema 4), `doctor` (exit 0, "context/ contract OK"), `doctor --sweep --json` (0 incomplete), `doctor --audit` (exit 0: no high or critical advisory)
- [x] CI doctor pin 0.43.0 -> 0.44.0; `context-doctor` check run on master head 695645c: success
- [x] Gates: typecheck, lint, test (1364 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
