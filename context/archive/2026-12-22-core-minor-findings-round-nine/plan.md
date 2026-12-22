# Plan: core-minor-findings-round-nine

Input: change.md. Complexity: small.

## Goal
1. The derived types of a base type that got another name are compared; a base type whose derived types only one spec lists is named in a note.
2. `init` never takes the `github-pages` environment for a server.
3. `**/` at the start of an alternative in braces matches files at the root too.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Base types of different names are paired when they share a discriminator key.
- The repeated findings of a `oneOf` beside a mapping are already gone with the change that matches types by key.

## Progress
- [x] Pairing and note, environment, glob
- [x] Tests: 5 that fail without the fix, beside globs that must keep their meaning
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
