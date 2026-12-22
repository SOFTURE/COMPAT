# Plan: client-usage-call-site-proof-misses

Input: change.md. Complexity: small.

## Goal
1. No proof from a destructured, caught or imported name, a type name declared twice, `any`, an alias, a type parameter, a leading `!`/`new` of a longer expression, or a renamed import.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A declared type proves a value only when it is a primitive, array, object type, enum or literal union declared once.
- The README already promised that a miss never proves "always sent".

## Progress
- [x] Declarations, types and unary shortcuts
- [x] Tests: 28; 18 fail without the fix, 10 pin what is still proved
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
