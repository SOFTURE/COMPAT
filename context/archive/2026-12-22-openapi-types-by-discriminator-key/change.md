---
status: archived
roadmap_item: null
---

# Change: openapi-types-by-discriminator-key

Source: issue #178 (review loop). Important (round 9): a derived type that got another name failed the gate on a request and hid its other changes in a response, because the types of a hierarchy were matched by schema name.

Scope: `src/layers/openapi` (`compare-specs.ts`, `align-schemas.ts`, `schema-renames.ts`, `schema-document.ts` in place of `compare-subtypes.ts` and `settle-all-of.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the CLI; a table of 30 to 40 contract changes with a known answer, written in 27 shapes of composition for requests and responses, showed the same mistake for a written `oneOf`, a renamed base class and an endpoint that uses a class in the middle of a hierarchy.
