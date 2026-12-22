# Plan: openapi-one-type-two-notations

Input: change.md. Complexity: small.

## Goal
1. Two specs that write one type in the notation of 3.0 and of 3.1 are equal in both directions, and a real change of that type is still `breaking`.
2. A request that takes more values than its one `const` is `safe`; one that takes fewer is `breaking`.
3. A map whose values were `additionalProperties: true` and have a type now is compared like one with `{}`.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `const` is read as an `enum` of one value, also in two 3.1 specs; an accept entry for a `const` check of oasdiff has to name the `enum` check now.
- A type of any value says about `null` what the other side says, unless both specs are 3.0: there a `nullable: true` that is gone stays a break, because generators write it for `object?` and the server may refuse `null` now.
- A union of plain types or of listed values is read as `type: [...]` or `enum` only when the other spec has no union there and the two say exactly the same; `integer` beside `number` and types with limits stay unions.
- `contentMediaType: application/octet-stream` is `format: binary` and `contentEncoding: base64` is `format: byte`; other media types and encodings stay changes.
- A type that allows only `null` is written as such, so it is no longer taken for one of any value.

## Progress
- [x] Notation of the resolved types
- [x] Tests: a table of 29 pairs, each equal in both directions and with one real change; 23 of 36 tests fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
