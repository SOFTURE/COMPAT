---
change_id: lower-ci-usage-threshold
title: "The weekly CI usage alert fires at the level the savings set"
status: archived
roadmap_item: null
branch: claude/adoring-darwin-dmq99n
created: 2027-01-02
updated: 2027-01-02
archived_at: 2027-01-02
---

# Change: lower-ci-usage-threshold

## Intent
The `ci-usage` workflow reports a finding above 200 minutes per 7 days instead of 300.

## Context
Cockpit issue #252, point 4. CU-1, CU-2 and CU-3 are on `master`.

## Constraints
- The default in the workflow (input and schedule) and in the script only.

## Notes
- frame skipped: the issue states the change.
- Archived 2027-01-02: the default threshold is 200.
