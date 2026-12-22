---
status: archived
roadmap_item: null
---

# Change: review-round-17-minors

Source: issue #178 (review loop). Minor (round 17): a new value of an integer enum body read `2.00` in the report, and the README did not say that a default `queryFn` built from the `queryKey` is not followed.

Scope: `src/layers/openapi/body-enums.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both; the client reader behaves as three builds before.
