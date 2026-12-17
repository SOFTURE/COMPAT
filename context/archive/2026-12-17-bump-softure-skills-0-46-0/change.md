---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-46-0

Source: cockpit issue #164 (the owner's word: bump `@softure-ai/skills` to 0.46.0, keep the default
`worktree.syncPush: "token"` since master has no branch protection, merge on green CI).

Scope: `@softure-ai/skills` ^0.45.2 -> ^0.46.0 (devDependency, lockfile), the pinned version in the `roadmap-sync`
workflow, and `worktree.syncPush: "token"` written explicitly in `context/workflow.json`.
Out of scope: the `"deploy-key"` setup; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a minor bump of the workflow package; its README (`worktree.syncPush`) and the installer's
  workflow template are the research (plan.md).
