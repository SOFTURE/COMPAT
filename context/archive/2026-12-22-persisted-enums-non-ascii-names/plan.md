# Plan: persisted-enums-non-ascii-names

Input: change.md. Complexity: small.

## Goal
1. The layer takes the same names as the tokenizer that reads the declarations.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The shared `CSHARP_NAME` pattern replaces three ASCII patterns.

## Progress
- [x] Shared name pattern in the config schema, discovery and the check for lost declarations
- [x] Tests: 2 fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor
