# Plan: roadmap-sync-action

Input: change.md, cockpit issue #161. Complexity: trivial (one config key, one workflow, one trigger line).

## Goal
1. `context/workflow.json` sets `worktree.cloudState: "action"`;
2. `.github/workflows/roadmap-sync.yml` matches the installer's output (push to master, `workflow_dispatch`,
   concurrency `roadmap-sync`, `softure-skills roadmap-sync --push` with the workflow token, then a dispatch of the
   workflow that holds `context-doctor`), with `actions/checkout` pinned by SHA like the rest of the project;
3. `ci.yml` accepts `workflow_dispatch`, so that dispatch does not fail with HTTP 422;
4. the installer prints no CI hint any more, `doctor` exits 0 (no `roadmap-sync-missing`), `roadmap-sync` is a
   no-op locally (no roadmap, issue queue);
5. after the merge the `roadmap-sync` run on master succeeds.

## Decisions (auto)
- The sync dispatches `ci.yml` (the file that holds `context-doctor`, the installer's choice) rather than a new
  doctor-only workflow: one place for the doctor job, as WORKFLOW §12.2 asks.
- master is not protected (`branches/master/protection`: HTTP 404, no rulesets), so the workflow token can push the
  sync commit; nothing to change. If protection is turned on later it needs a bypass for GitHub Actions.
- Verification on two real item merges (issue step 6) waits for the first roadmap items: this project runs on the
  issue queue and has no active roadmap, so the sync has nothing to mark yet. Issue #161 stays open until then.

## Progress
- [x] `cloudState: "action"`; `roadmap-sync.yml`; `workflow_dispatch` on `ci.yml`
- [x] installer: no CI hint; `doctor`: "context/ contract OK"; `roadmap-sync` (local, no push): "already in sync"
- [x] Gates: typecheck, lint (workflow and config change only; no source touched); language scan of the diff (no hits)
