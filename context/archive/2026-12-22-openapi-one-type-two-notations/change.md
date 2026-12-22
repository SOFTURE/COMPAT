---
status: archived
roadmap_item: null
---

# Change: openapi-one-type-two-notations

Source: issue #178 (review loop). Important (round 12): a type that OpenAPI 3.0 and 3.1 write differently was `breaking` although nothing changed: one value as `enum: ["a"]` against `const: "a"`, any value as `nullable: true` against `{}`, a file as `format: binary` against `contentMediaType`; `const` that became an `enum` with more values was `breaking` in a request.

Scope: `src/layers/openapi` (`merge-schemas.ts`, `pair-types.ts`, `read-schemas.ts`), tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, with the output of pydantic, of zod and of `oasdiff upgrade`.
