---
change_id: bump-softure-skills-0-58-0
status: archived
created: 2027-01-02
updated: 2027-01-02
archived_at: 2027-01-02
roadmap_item: null
---

# Change: bump-softure-skills-0-58-0

Source: cockpit issue #247 (bump `@softure-ai/skills` to 0.58.0, re-run the installer, run `doctor --fix --write` and
commit what it removes, correct any row an earlier sync marked `done` from a bare `done_code`, merge on green CI).

Scope: `@softure-ai/skills` ^0.57.0 -> ^0.58.0 (devDependency, lockfile), its pinned version in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, and the managed block in `AGENTS.md`.
Out of scope: `context/state.json` (`cloudState: "action"`), releasing, tagging, publishing or deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
- Archived 2027-01-02: the package and both pins are on 0.58.0; `doctor --fix --write` made 0 edits and no row needed
  a correction.
