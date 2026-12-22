# Plan: openapi-untyped-values-and-inherited-keys

Input: change.md. Complexity: small.

## Goal
1. `const: 1` and `const: true` without a type equal the typed value, and a number that became one of a few values is a break of the request.
2. A map of `true` that got values that may be `null` has no break for `null`, in both directions.
3. In a `oneOf` of derived types the discriminator keys of their base type count: another key is `breaking`, another name under the same key is not.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Only a list of values of one kind gets a type; whole numbers are `integer`.
- `{}` between two 3.0 specs keeps the earlier decision; only `true` says that `null` is allowed.
- The keys come from a base type of every listed type, only when the union has no discriminator itself and lists two types or more, since one type alone is a wrapped reference.
- The README lists what else oasdiff does not compare: types and values of response headers, limits on the items of an array parameter, and the items of an array that becomes one of several types.

## Progress
- [x] Types of listed values, maps of `true`, inherited keys
- [x] Tests: 8 fail without the fix, the others pin wrapped references, new types and unions that write the discriminator
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
