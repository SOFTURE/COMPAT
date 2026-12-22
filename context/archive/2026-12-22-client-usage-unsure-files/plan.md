# Plan: client-usage-unsure-files

Input: change.md. Complexity: small.

## Goal
1. The slash of a JSX tag is never read as the start of a regular expression.
2. A file the scanner may have lost its way in proves nothing: no call site, no type, no hook result.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Doubt is a literal or comment nobody closes, a quote right after a word or a `}`, a `//` that opens no comment, or a bracket without its pair.
- A generated client with such a doubt keeps its operations, all of them called, and gives no type.

## Progress
- [x] Tokenizer, doubt line, stop reason with the place
- [x] Tests: 17 fail without the fix; the others pin ordinary files that are still proved
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
