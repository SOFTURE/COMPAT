# Plan: client-usage-nullable-aliases

Input: change.md. Complexity: small.

## Goal
1. The generated type proves a property only when every part of it is accounted for, in the normal and the rollback view.
2. Aliases of primitives, DTOs, enums and date library classes stay proven.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Aliases are followed to their declarations; `any`, an imported type, an indexed access, a conditional type, a type parameter and a name declared twice prove nothing.
- An alias that adds only `null` still proves that the property is sent, which is all the required rule asks.
- `null` inside an array, an object type or type arguments no longer counts as `null` of the value itself.
- The classes of moment, dayjs, luxon and js-joda count as known, since NSwag writes dates with them.

## Progress
- [x] Type shapes, values of named types, type proof
- [x] Tests: 23 fail without the fix; the others pin what is still proved
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
