# Plan: bump-softure-packages-2026-12-15

Input: change.md. Complexity: trivial (one devDependency, one CI pin, the installer's managed block).

## Goal
1. `@softure-ai/skills` is 0.45.2 in `package.json`, the lockfile and `node_modules` (newest on npm);
2. the CI `context-doctor` job runs `@softure-ai/skills@0.45.2`;
3. `npx softure-skills` and `npx softure-skills state` leave the managed block and `context/state.json` current;
   `npx softure-skills doctor`, `doctor --sweep` (no incomplete entries) and `doctor --audit` exit 0;
4. every gate in `context/workflow.json` passes, plus `npm run build` and `npm run test:pack`.

## What 0.45.x changes for this project
| Change | Step for this project |
| --- | --- |
| New `worktree.cloudState: "action"` (a `roadmap-sync` workflow writes the roadmap state on the main branch) | none: this project uses the default (`cloudState` unset) and the issue queue; the managed block in `AGENTS.md` gains the paragraph via the installer |
| Roadmap closing gate allows open changes of queued roadmaps in `context/changes/` | none: no live roadmap |
| doctor, `context_state.py`, `wt-roadmap.py`, `wt_release.py` updates | none: `state` produces no diff in `context/state.json`, doctor exits 0 |

## Decisions (auto)
- No new tests: the bump changes no project code.
- `cloudState` stays at the default; switching to `"action"` is not part of a package bump.

## Progress
- [x] Install skills 0.45.2; installer (managed block: +cloudState "action" paragraph), `state` (no diff), `doctor` (exit 0, "context/ contract OK"), `doctor --sweep --json` (0 incomplete), `doctor --audit` (exit 0: no high or critical advisory)
- [x] CI doctor pin 0.44.1 -> 0.45.2; `context-doctor` check run on master head 5d592f3: success
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped), build, test:pack (4 passed); language scan of the diff (no hits)
