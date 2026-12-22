# Plan: tags-globs-init-regex

Input: change.md. Complexity: small.

## Goal
1. Prereleases sort before their release; a tag glob is always a pattern.
2. An invalid glob is a config error with exit code 2 in every layer.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- One shared `globSchema`.
- Tag names with a dash in the prefix (`app-10.0.0`) keep their version order.

## Progress
- [x] Resolver, schema, pattern
- [x] Tests: 14, all fail without the fix, and one large-input test
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
