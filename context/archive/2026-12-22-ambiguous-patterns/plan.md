# Plan: ambiguous-patterns

Input: change.md. Complexity: small.

## Goal
1. No pattern can match one text in more than one way inside a repetition; each keeps matching what it matched.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A third pattern (flow members of a compose environment) was cubic in blanks and is trimmed first.
- The remaining patterns are at worst quadratic, on input nobody writes by hand; they stay.

## Progress
- [x] Three patterns
- [x] Tests: 4 with long odd input, which do not finish in 40 s without the fix, and 2 that pin what the rename pattern reads
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
