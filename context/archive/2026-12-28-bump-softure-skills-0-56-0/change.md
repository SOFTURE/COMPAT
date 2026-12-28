---
change_id: bump-softure-skills-0-56-0
status: archived
created: 2026-12-28
updated: 2026-12-28
archived_at: 2026-12-28
roadmap_item: null
---

# Change: bump-softure-skills-0-56-0

Source: cockpit issue #243 (bump `@softure-ai/skills` to 0.56.0, re-run the installer, run `doctor` and settle any
`change-outside-active-roadmap` or `change-not-archived` finding in the same pull request, merge on green CI).

Scope: `@softure-ai/skills` ^0.55.0 -> ^0.56.0 (devDependency, lockfile), its pinned version in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, and the managed block in `AGENTS.md`.
Out of scope: `context/state.json` (`cloudState: "action"`), releasing, tagging, publishing or deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
- Archived 2026-12-28: the package and both pins are on 0.56.0; the doctor reported no finding, so no change folder moved.
