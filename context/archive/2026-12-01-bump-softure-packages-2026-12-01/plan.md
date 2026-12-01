# Plan: bump-softure-packages-2026-12-01

Input: change.md. Complexity: trivial (one devDependency, one dependency patch bump, one CI pin, regenerated files).

## Goal
1. `@softure-ai/skills` is 0.42.1 in `package.json`, the lockfile and `node_modules` (newest on npm);
2. the CI `context-doctor` job runs `@softure-ai/skills@0.42.1`;
3. `npx softure-skills` refreshed the managed block; `npx softure-skills state` regenerated `context/state.json`;
   `npx softure-skills doctor` exits 0;
4. `zod` is at a version fixed for GHSA-mrhx-c7xc-m3w5; `npx softure-skills doctor --audit` exits 0;
5. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## What 0.42.1 changes for this project
| Change | Step for this project |
| --- | --- |
| Managed block: filing SOFTURE gaps through `gh api` REST, cockpit issues as the owner's word, cockpit author check by `author_association` | installer refreshed `AGENTS.md`; no project code |
| `doctor --audit` (npm audit at high) and the routine's nightly audit step | ran it: zod high advisory, bumped in this change |
| Several roadmaps closed before one release feed `owner_queue` | `state` regenerated: no diff |

## Decisions (auto)
- zod goes to 4.6.7, the newest patch (the lowest fixed is 4.6.6; 4.6.7 is in the same patch line and current).
- No new tests: the bumps change no project code; the existing suite covers zod's use at the boundaries.

## Progress
- [x] Install skills 0.42.1 and zod 4.6.7; installer (managed block refreshed), `state` (no diff), `doctor` (exit 0, "context/ contract OK"), `doctor --audit` (exit 0: no high or critical advisory; before the bump: zod high, GHSA-mrhx-c7xc-m3w5)
- [x] CI doctor pin 0.41.2 -> 0.42.1; `context-doctor` check run on master head c8b1269: success
- [x] Gates: typecheck, lint, test (1364 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
