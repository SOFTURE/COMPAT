# Plan: config-slash-comments-template-literal

Input: change.md. Complexity: small.

## Goal
1. Keys inside a template literal are read; an unquoted `amqp://host/queue` keeps its text.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- For `slash` a backtick opens a string that may span lines, and `//` right after `:` is not a comment; `hash` is unchanged.

## Progress
- [x] Comment stripper
- [x] Tests: 4; 3 fail without the fix, 1 pins `hash`
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
