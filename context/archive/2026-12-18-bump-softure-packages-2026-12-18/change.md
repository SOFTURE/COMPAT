---
status: archived
roadmap_item: null
---

# Change: bump-softure-packages-2026-12-18

Source: the nightly package-update routine (`routines/package-updates.md`).

Scope: `@softure-ai/skills` ^0.46.0 -> ^0.46.1 (devDependency, lockfile), its pinned versions in the `roadmap-sync`
workflow (0.46.0) and the `context-doctor` job of `ci.yml` (0.45.2, left behind by an earlier bump).
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a patch bump of the workflow package; the package diff (WORKFLOW.md and `wt-roadmap.py`:
  roadmap-sync also settles rows of queued `foundation/roadmaps/roadmap-<name>.md` files) is the research (plan.md).
