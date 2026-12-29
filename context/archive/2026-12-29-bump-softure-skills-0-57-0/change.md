---
change_id: bump-softure-skills-0-57-0
status: archived
created: 2026-12-29
updated: 2026-12-29
archived_at: 2026-12-29
roadmap_item: null
---

# Change: bump-softure-skills-0-57-0

Source: cockpit issue #245 (bump `@softure-ai/skills` to 0.57.0, re-run the installer, run `doctor --fix --write` and
commit what it moves, settle any remaining `queued-roadmap-settled-entry` in the same pull request, merge on green CI).

Scope: `@softure-ai/skills` ^0.56.0 -> ^0.57.0 (devDependency, lockfile), its pinned version in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, and the managed block in `AGENTS.md`.
Out of scope: `context/state.json` (`cloudState: "action"`), releasing, tagging, publishing or deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
- Archived 2026-12-29: the package and both pins are on 0.57.0; `doctor --fix --write` made 0 edits and no finding remains.
