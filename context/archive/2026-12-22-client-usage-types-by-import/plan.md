# Plan: client-usage-types-by-import

Input: change.md. Complexity: small.

## Goal
1. A type, or a schema of `z.infer`, counts only when the import leads to its declaration in a read source or in the generated client.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Imports are followed by relative paths, aliases of a folder above the file, packages of the repository and barrel files that were read.
- A name that is neither declared nor imported is unknown, and so is one renamed on the way.
- Test fixtures that used a type of another file without importing it now import it; the fixture of the package test keeps the client in the package it imports from.

## Progress
- [x] Name resolver, types and schemas by declaring file, type parameters that hide an import
- [x] Tests: 25 fail without the fix; the others pin what is still proved
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
