---
status: archived
roadmap_item: null
---

# Change: openapi-one-name-per-type

Source: issue #178 (review loop). Minor (round 11): specs with many types that use each other through nullable references took long (80 types with 6 references each: 28.6 s, oasdiff alone 0.7 s).

Scope: `src/layers/openapi` (`read-schemas.ts`, `pair-types.ts`), tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: every wrapped reference got a component name of its own, and oasdiff follows every path through types with different names.
