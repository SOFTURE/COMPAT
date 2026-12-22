# Plan: preconditions-plain-names

Input: change.md. Complexity: small.

## Goal
1. Only names made of letters, digits, `_` and `$` reach the preconditions command.
2. A table with another name keeps its class and says why, whatever the command prints.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- An allow-list instead of escaping: the command is the consumer's and may be written in any language, so no escaping fits all of them.
- Letters of every alphabet are allowed; spaces, quotes, dots inside a part and dashes are not.

## Progress
- [x] Allow-list in `getPreconditionTables` and `applyPreconditions`
- [x] Tests: 2, both fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
