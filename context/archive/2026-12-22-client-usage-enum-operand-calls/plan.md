# Plan: client-usage-enum-operand-calls

Input: change.md. Complexity: small.

## Goal
1. An index or an equality operand that reads the property counts as a branch unless its value is provably something else.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Provably something else means that a member is read from it at the end (`x.type.length`, `load(x.type).id`), or that the word is an object key or a called function.
- The operand ends at a weaker operator, a bracket that opens around it, or a second value next to it, so code before or after the comparison is never part of it.
- `x["type"]` reads the property like `x.type`.

## Progress
- [x] Operand reader in place of the list of recognised forms
- [x] Tests: 20, of which 17 fail without the fix and 3 guard against new false alarms
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
