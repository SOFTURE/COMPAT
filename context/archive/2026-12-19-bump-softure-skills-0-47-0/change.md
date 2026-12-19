---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-47-0

Source: cockpit issue #172 (bump `@softure-ai/skills` to 0.47.0, merge on green CI).

Scope: `@softure-ai/skills` ^0.46.1 -> ^0.47.0 (devDependency, lockfile) and its pinned versions in the
`roadmap-sync` workflow and the `context-doctor` job of `ci.yml`. If the doctor reports the new `change-id-reused`
error, give the open change a unique id (folder, `change_id`, roadmap row).
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a minor bump of the workflow package; the release notes in the issue (roadmap-sync settles a
  row only from a matching archived change with a `## Roadmap handoff`; new doctor error `change-id-reused`) are
  the research (plan.md).
