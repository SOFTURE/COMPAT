# Plan: message-contracts-inner-nullability

Input: change.md. Complexity: small.

## Goal
1. A `?` that only annotates a reference type inside a property type gives `message-property-nullability-changed`, as it does on the property itself.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The `?` of a value type inside a type (`List<int?>`) changes the wire type and stays `breaking`.
- A type declared outside the sources may be a value type, so its annotation inside a generic also stays `breaking`.

## Progress
- [x] Comparison without inner annotations of reference types
- [x] Tests: 13, of which 7 fail without the fix and 6 guard the type changes
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
