---
status: archived
roadmap_item: null
---

# Change: openapi-body-enums-oasdiff-settings

Source: issue #178 (review loop). Minor (round 14): a new value of an enum that is the whole response body was found beside oasdiff, so it was `breaking` for an operation that `--unmatch-path`, `--filter-extension` or `x-stability-level: alpha` leaves out, and missed when the stripped prefixes differ.

Scope: `src/layers/openapi` (the new `body-enums.ts`, `align-specs.ts`, `compare-specs.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff 1.33.0; the same enum as a property followed every setting.
