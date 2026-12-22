# Plan: behaviour-start-stop-robustness

Input: change.md. Complexity: small.

## Goal
1. A server that a successful `start` script left in the background lives until `stop`; a `stop` that already runs survives an interrupt within the 7 seconds.
2. A failed `setup` or export command shows its stdout too; `verify` reads `git describe` output; git's own reason is shown when it refuses a repository; a config with a byte order mark is read.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Without a `stop` command the background server is still stopped with the script, and the README says so.
- A leading `::` in a command's printed lines is broken with a zero-width space, because the report may go to a CI job log.

## Progress
- [x] Code and README
- [x] Tests: 8, all fail without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
