---
status: archived
roadmap_item: null
---

# Change: openapi-enum-response-bodies

Source: issue #178 (review loop). Important (round 13): a new value of an enum that is the whole body of a response (`GET /status` that returns an enum) was not reported, because oasdiff has a check for it only on properties; the gate passed.

Scope: `src/layers/openapi` (`align-specs.ts`, `compare-specs.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, and found no such check in `oasdiff checks changelog`.
