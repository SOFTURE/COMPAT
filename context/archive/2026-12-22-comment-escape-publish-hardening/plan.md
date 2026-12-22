# Plan: comment-escape-publish-hardening

Input: change.md. Complexity: small.

## Goal
1. A cut comment shows its note; only a comment by a bot or by someone of the repository is updated.
2. Report text starts no link, image or mention.
3. The publish jobs install without scripts and keep no git credentials.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `prepack` still builds the package after `npm ci --ignore-scripts`.

## Progress
- [x] Action step, escaping, workflow
- [x] Tests: 9, all fail without the change; they run the real step script with a stand-in `gh`
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
