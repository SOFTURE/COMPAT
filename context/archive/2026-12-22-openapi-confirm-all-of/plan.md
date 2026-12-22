# Plan: openapi-confirm-all-of

Input: change.md. Complexity: small.

## Goal
1. A change that oasdiff lowered inside an `allOf` is `breaking` only when it is still an error for the operation once every `allOf` is merged.
2. A real break inside an `allOf`, also between closed classes and in YAML, stays `breaking`.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- oasdiff runs a second time only when the first run lowered something; the merged specs are temporary copies without `additionalProperties: false`, because closed branches merge into an empty schema.
- When the merged specs cannot be compared, the changes stay `breaking`.
- Also from this review: the README's `oasdiff.args` example uses a flag that `changelog` has, and an evidence path stays on one line of the report.

## Progress
- [x] Second comparison, class, README
- [x] Tests: 10 with the real oasdiff (3 real breaks, 6 refactorings, 1 list check) and 1 for the report; 7 fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
