---
status: archived
roadmap_item: null
---

# Change: action-multi-line-args

Source: issue #178 (review loop). Important (round 2): the action read only the first line of a multi-line `args` input, so flags such as `--require` were dropped; a bare version in `package` named another npm package.

Scope: `action.yml`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI.
