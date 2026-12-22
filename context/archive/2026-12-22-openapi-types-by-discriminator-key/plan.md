# Plan: openapi-types-by-discriminator-key

Input: change.md. Complexity: small.

## Goal
1. A type that only changed its name is no break, and its other changes are reported.
2. The same type under another discriminator key is a break for requests and responses.
3. The derived types are also compared where an endpoint uses a class in the middle of the hierarchy.
4. A change that a written `oneOf` and a mapping both show is listed once (minor finding of the same review).
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Both specs are compared once more as temporary copies in which a union branch is named by its discriminator key; the report shows the schema names of the specs.
- Without a key, a type counts as renamed only when its content is the same and only one such pair exists; one that also changed stays removed and added.
- A new type under a mapping stays `needs-action` in a response; in a `oneOf` that the spec writes, oasdiff's level stays.

## Progress
- [x] Alignment of the schemas, comparison, removal of the two modules they replace
- [x] Tests: 18 with the real oasdiff, 15 fail without the fix, and 5 unit tests of the rename search
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
