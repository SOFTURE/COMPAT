---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-51-1

Source: cockpit issue #226 (bump `@softure-ai/skills` to 0.51.1, move `actions/checkout` to v7.0.1 in the
`roadmap-sync` workflow and the `context-doctor` job, merge on green CI).

Scope: `@softure-ai/skills` ^0.51.0 -> ^0.51.1 (devDependency, lockfile), its pinned versions in the `roadmap-sync`
workflow and the `context-doctor` job of `ci.yml`, the `actions/checkout` pin in those two places, and whatever the
installer and `softure-skills state` regenerate.
Out of scope: the `actions/checkout` pins in the other `ci.yml` jobs and in `release.yml` (the issue names two
places only); releasing, tagging, publishing or deploying.

## Notes
- research skipped: a patch bump of the workflow package; the steps are named in the issue (plan.md).
