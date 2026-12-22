# Plan: openapi-yaml-nullable

Input: change.md. Complexity: small.

## Goal
1. A YAML spec says the same about `null` as the JSON spec with the same content, in one version and across versions.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- No YAML parser is added: the spec is converted with the key `nullable` under a random `x-` name, which oasdiff keeps, and the name is put back in the JSON; the same text anywhere else is restored too.
- The extra rule that kept every nullability break of a converted spec is gone, since nothing is lost any more.
- A component that is itself named `nullable` and used by a reference cannot be converted this way; the findings are then those of the written specs and a note says so.

## Progress
- [x] Conversion
- [x] Tests: 3 fail without the fix, 2 pin a property named `nullable` and the removed copy
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
