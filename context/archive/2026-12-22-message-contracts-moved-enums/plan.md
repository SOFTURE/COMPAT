# Plan: message-contracts-moved-enums

Input: change.md. Complexity: small.

## Goal
1. Whatever makes a property type read as unchanged is compared itself.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Two enums are one only when a property that both refs have names them; two unrelated `Status` enums are not compared, so no false `breaking`.
- `enum-removed` and `enum-added` stay, so existing accept entries keep working; the message names the new place.
- Renamed and moved message types were already compared with their pair; nothing to change there.
- An enum at one ref and an object of the same name at the other is `message-property-type-changed`.

## Progress
- [x] Enums paired by the properties that name them
- [x] Tests: 8 fail without the fix, both storages, nullable and generic types, nested enums
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
