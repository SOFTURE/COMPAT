# Plan: tokenizer-division-after-operand

Input: change.md. Complexity: small.

## Goal
1. A `!` behind an operand, `++` and `--` end an operand, so a `/` behind them divides.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `!` behind a word such as `return` still negates a regular expression.

## Progress
- [x] `endsOperand` for code and for template holes
- [x] Tests: one fails without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
