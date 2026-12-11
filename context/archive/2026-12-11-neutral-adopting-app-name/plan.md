# Plan: neutral-adopting-app-name

Input: change.md. Complexity: small (mechanical rename, one new test).

## Goal
1. A case-insensitive search of the tracked files and file names finds the private app name nowhere;
2. `test/public-text.test.ts` fails when the name comes back, without spelling the name (it keeps only its SHA-256);
3. every gate in `context/workflow.json` passes.

## Decisions (auto)
- Placeholder `Acme` in the case of the original (`ACME.Worker.Sync`, `AcmeDbContext`, `acme.client.ts`): one neutral
  name keeps the examples readable and consistent.
- The guard hashes every window of the name's length inside each letter run, so it also catches the name inside a
  longer identifier; scanning 2.5 MB of tracked text takes under a second.
- Archived `context/` artifacts are tracked public text too, so they are rewritten as well.

## Progress
- [x] Rename in 78 files and one fixture file name; one `init` expectation reordered (the renamed folder now sorts first)
- [x] Guard test `test/public-text.test.ts` (2 tests); checked that it fails on a reintroduced name in README.md
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped); doctor OK; language scan of the diff (no hits)
