---
status: archived
roadmap_item: null
---

# Change: openapi-own-command-output

Source: issue #178 (review loop). Important (round 4): two `command` APIs with the same `output` were both compared with the spec of the last one, so a breaking change of the first passed.

Scope: `src/layers/openapi/config.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the built CLI; all specs of a side are prepared in one checkout before anything is compared.
