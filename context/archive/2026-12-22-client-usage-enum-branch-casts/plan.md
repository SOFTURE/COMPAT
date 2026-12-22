# Plan: client-usage-enum-branch-casts

Input: change.md. Complexity: small.

## Goal
1. `ICONS[n.type as Kind]`, `ICONS[n.type!]` and `(n.type as Kind) === "X"` count as branches.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A cast, parentheses, a call around the operand and a call without arguments on it leave the operand the same.
- A comparison with a literal that names no member is still no branch.

## Progress
- [x] Operand reader
- [x] Tests: 15; 13 fail without the fix, 2 guard against counting too much
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
