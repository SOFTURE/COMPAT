# Plan: client-usage-calls-hidden-in-jsx

Input: change.md. Complexity: small.

## Goal
1. A word the tokenizer did not read as code or as a plain string counts as referenced.
2. The call-site proof stops when a call may hide in such text; the enum scanner no longer counts it as read.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The tokenizer still knows no JSX: comparing the raw words with the words it read finds what it lost, whatever the cause.
- A string counts as plain only when it is closed and holds no brackets; a `//` right after `:` opens no comment.

## Progress
- [x] Hidden words, the unterminated flag, the three users
- [x] Tests: 7, all fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
