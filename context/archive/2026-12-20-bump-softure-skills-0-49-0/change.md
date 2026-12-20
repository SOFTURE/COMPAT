---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-49-0

Source: cockpit issue #176 (bump `@softure-ai/skills` to 0.49.0, run `doctor --fix --write`, merge on green CI).

Scope: `@softure-ai/skills` ^0.48.0 -> ^0.49.0 (devDependency, lockfile) and its pinned versions in the
`roadmap-sync` workflow and the `context-doctor` job of `ci.yml`; settle `carried` rows written in older forms
whose target is done or dropped, and fix any row the doctor reports as `carried-target-unknown`.
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a minor bump of the workflow package; the release notes in the issue (older `carried` row forms
  are recognised and settled with their target, new doctor error `carried-target-unknown`) are the research
  (plan.md).
