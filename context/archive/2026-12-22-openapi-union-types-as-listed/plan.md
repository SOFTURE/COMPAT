# Plan: openapi-union-types-as-listed

Input: change.md. Complexity: small.

## Goal
1. Without a mapping the name of a type is its discriminator key, unless its property lists other values itself, so another name is `breaking`.
2. A type of a union stays the same when only what stands beside the union changed.
3. `readOnly`, `writeOnly` and `default` stay with the property, also when its type is a union, a base type or a wrapped reference.
4. A wrapper that only limits a nullable type, or says where it is used, does not forbid `null`.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The review asked for a rule that lets a break of the resolved specs count only where the written comparison is blind. It was not put in: per request or response it is off as soon as one property uses a wrapper, so the same false alarms return in ordinary DTOs; per place it would have to map the text of a finding back to a schema; and every gap in the list of what oasdiff cannot read would hide a real break. The causes are fixed where the resolved spec said something else than the written one, and random specs compared both verdicts.
- A key from a type name only keeps two differently named types apart; the same name under a new mapping key stays oasdiff's rating, because adding a mapping often only documents the values.
- Types are compared as the union lists them first, then together with what stands beside the union.

## Progress
- [x] Reader, pairing and merging of schemas
- [x] README
- [x] Tests: 10 fail without the fix, 3 pin renamed types that list their value and read-only plain references
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
