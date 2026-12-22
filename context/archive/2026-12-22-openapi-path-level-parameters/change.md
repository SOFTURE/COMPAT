---
status: archived
roadmap_item: null
---

# Change: openapi-path-level-parameters

Source: issue #178 (review loop). Important (round 5): changes to parameters declared for a whole path were not compared, so a breaking request change gave no finding.

Scope: `src/layers/openapi/oasdiff.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the real oasdiff, whose `changelog` ignores most path-level parameter changes unless `--flatten-params` is set.
