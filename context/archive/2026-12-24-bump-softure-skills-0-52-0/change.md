---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-52-0

Source: cockpit issue #234 (bump `@softure-ai/skills` to 0.52.0, move the two workflow commands to
`npx --yes --ignore-scripts`, fix any `archive-handoff-missing`, merge on green CI).

Scope: `@softure-ai/skills` ^0.51.1 -> ^0.52.0 (devDependency, lockfile), the pinned command in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, and whatever the installer and `softure-skills state` regenerate.
Out of scope: releasing, tagging, publishing or deploying.

## Notes
- research skipped: a bump of the workflow package; the steps are named in the issue (plan.md).
