---
status: archived
roadmap_item: null
---

# Change: bump-softure-skills-0-48-0

Source: cockpit issue #174 (bump `@softure-ai/skills` to 0.48.0, run `doctor --fix --write`, merge on green CI).

Scope: `@softure-ai/skills` ^0.47.0 -> ^0.48.0 (devDependency, lockfile) and its pinned versions in the
`roadmap-sync` workflow and the `context-doctor` job of `ci.yml`; settle `carried` rows whose target is done or
dropped (`carried-target-settled`) and archive a queued roadmap left with no open rows (`queued-roadmap-done`).
Out of scope: everything else; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a minor bump of the workflow package; the release notes in the issue (carried rows settle with
  their target, state.json no longer counts carried rows, new doctor error `carried-target-settled`) are the
  research (plan.md).
