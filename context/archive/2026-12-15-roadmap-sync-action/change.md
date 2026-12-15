---
status: archived
roadmap_item: null
---

# Change: roadmap-sync-action

Source: cockpit issue https://github.com/SOFTURE/COMPAT/issues/161 (the owner's decision: roll out the shared
post-merge roadmap state automation, `worktree.cloudState: "action"`).

Scope: `worktree.cloudState: "action"` in `context/workflow.json`; `.github/workflows/roadmap-sync.yml` as printed
by the `@softure-ai/skills` 0.45.2 installer; `workflow_dispatch` on `ci.yml`, so the sync workflow can start the
`context-doctor` workflow on its commit.
Out of scope: releasing, tagging, publishing or deploying; branch protection (owner setting).

## Notes
- research skipped: the installer prints the workflow and the doctor names the contract (`roadmap-sync-missing`);
  both are the research (plan.md).
- `@softure-ai/skills` is already 0.45.2, the newest on npm (bumped in #160); no other `@softure-ai/*` dependency.
