---
status: archived
roadmap_item: null
---

# Change: openapi-union-types-as-listed

Source: issue #178 (review loop). Important (round 11): a type renamed in a union whose discriminator has no mapping passed as unchanged, and an optional property beside `anyOf` alternatives or a required `readOnly` union property was reported as `breaking`.

Scope: `src/layers/openapi` (`read-schemas.ts`, `pair-types.ts`, `merge-schemas.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each case with the real oasdiff on specs as NestJS, FastAPI, NSwag, Swashbuckle and hand-written files have them.
