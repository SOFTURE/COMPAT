# Plan: redact-secrets-stop-on-interrupt

Input: change.md. Complexity: small.

## Goal
1. The GitHub tokens and the header variables of `serve` sources become `***` in reports and log files.
2. `stop` runs once on SIGINT or SIGTERM, within a short time.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Values under 8 characters are not replaced: that would garble ordinary text.
- A second signal exits at once.

## Progress
- [x] Redactor, interrupt cleanup
- [x] Tests: unit, end-to-end and a real SIGTERM against the packed CLI; all fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
