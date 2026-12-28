---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-53-0

Source: cockpit issue #237 (bump `@softure-ai/skills` to 0.53.0, re-run the installer for the Performance rules,
refresh `context/state.json`, merge on green CI).

Scope: `@softure-ai/skills` ^0.52.0 -> ^0.53.0 (devDependency, lockfile), its pinned version in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, and whatever the installer and `softure-skills state` regenerate.
Out of scope: releasing, tagging, publishing or deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
- The bump and the installer were run before these artifacts were written; the plan records the same steps.
