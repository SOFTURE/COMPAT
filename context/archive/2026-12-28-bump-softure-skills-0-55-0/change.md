---
change_id: bump-softure-skills-0-55-0
status: archived
created: 2026-12-28
updated: 2026-12-28
archived_at: 2026-12-28
roadmap_item: null
---

# Change: bump-softure-skills-0-55-0

Source: cockpit issue #241 (bump `@softure-ai/skills` to 0.55.0, re-run the installer, give the `context-doctor`
checkout `fetch-depth: 2`, keep `context/state.json` out of the pull request, `doctor` exits 0, merge on green CI).

Scope: `@softure-ai/skills` ^0.54.0 -> ^0.55.0 (devDependency, lockfile), its pinned version in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, that job's checkout depth, and the managed block in `AGENTS.md`.
Out of scope: `context/state.json` (`cloudState: "action"`), releasing, tagging, publishing or deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
- The steps of 0.54.0 are already on `master` (#239, #240).
- Archived 2026-12-28: the package, both pins and the checkout depth are on 0.55.0.
