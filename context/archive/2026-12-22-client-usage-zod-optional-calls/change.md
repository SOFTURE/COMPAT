---
status: archived
roadmap_item: null
---

# Change: client-usage-zod-optional-calls

Source: issue #178 (review loop). Minor (round 11): a zod member with `.exactOptional()`, with `.prefault(...)` read through `z.input`, or changed by `.apply(...)` proved that the client always sends the property, so a new required property turned `safe`.

Scope: `src/layers/client-usage/read-zod-types.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: found by running the zod reader end to end with the real oasdiff; zod 4.6.7 parses an object without such a member.
