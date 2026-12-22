# Plan: action-multi-line-args

Input: change.md. Complexity: small.

## Goal
1. Every flag of `args` reaches the CLI, on one line or several.
2. A bare version or dist-tag in `package` means `@softure-ai/compat`.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A full spec, a path, a URL and a tarball name stay as they are.

## Progress
- [x] Check step
- [x] Tests: 11 that run the real step script with a stand-in `npx`; 4 fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
