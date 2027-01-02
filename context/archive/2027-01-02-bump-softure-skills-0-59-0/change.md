---
change_id: bump-softure-skills-0-59-0
status: archived
created: 2027-01-02
updated: 2027-01-02
archived_at: 2027-01-02
roadmap_item: null
---

# Change: bump-softure-skills-0-59-0

Source: cockpit issue #257 (bump `@softure-ai/skills` to 0.59.0, re-run the installer, add the printed `ci-usage`
workflow and run it once after the merge, set the threshold if 2000 minutes a month does not fit, write a CI estimate
on every queued roadmap, merge on green CI).

Scope: `@softure-ai/skills` ^0.58.0 -> ^0.59.0 (devDependency, lockfile), its pinned version in `roadmap-sync.yml` and
the `context-doctor` job of `ci.yml`, the managed block in `AGENTS.md`, and `ci-usage.yml`, where the packaged report
replaces this repository's own script and its test, with the threshold in `context/workflow.json`.
Out of scope: `context/state.json` (`cloudState: "action"`), the other workflows, releasing, tagging, publishing or
deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
- The artifacts were written after the installer run and the workflow edits, not before them.
- Archived 2027-01-02: the package and all pins are on 0.59.0. The manual `ci-usage` run follows the merge; its result
  goes on #257.
