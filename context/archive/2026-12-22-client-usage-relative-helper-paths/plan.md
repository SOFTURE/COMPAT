# Plan: client-usage-relative-helper-paths

Input: change.md. Complexity: small.

## Goal
1. A relative path counts like a name: it keeps the class of the operations it may call.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Same list and same rules as for a name; only the pattern is wider, and a hole of a template literal stands for a parameter.

## Progress
- [x] Pattern for relative paths
- [x] Tests: one fails without the fix
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor
