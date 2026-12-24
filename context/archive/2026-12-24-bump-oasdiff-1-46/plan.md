# Plan: bump-oasdiff-1-46

Input: change.md, research.md. Complexity: small.

## Goal
1. `PINNED_OASDIFF` names v1.46.0 with verified archive and binary checksums; install hint, CI, release workflow and
   README name v1.46.0;
2. `WARNING_CHECK` matches exactly the checks 1.46 rates as a warning;
3. an enum that is the whole response body gives one `response-body-enum-value-added` per value, behind a reference,
   a nullable reference or written in place;
4. no internal `compat__` name in a shared-schema text;
5. every gate passes with oasdiff 1.46 on PATH and `COMPAT_REQUIRE_OASDIFF=1`, plus the PR's CI.

## Decisions (auto)
- The `whole-body` repeat stays (oasdiff misses a nullable reference); the repeated body loses its own `enum`, so
  oasdiff compares it once, and oasdiff's own check on a body written in place is shown under the same id and text.
- `--flatten-params` stays: harmless on 1.46 and still needed by an older oasdiff a consumer may configure.
- One finding for a shared schema, as oasdiff now reports it; tests follow. The new revision evidence is kept.
- README "not compared" list loses the three gaps 1.46 closes.

## Progress
- [x] Pin, checksums, hint, workflows, README moved to v1.46.0
- [x] `WARNING_CHECK` extended; `knows which checks oasdiff rates as a warning` passes on 1.46
- [x] Body enums: repeated body without `enum`, native check mapped; new test for a body written in place
- [x] Shared-schema name restored in `restoreNames`; composition and evidence tests updated
- [x] Gates: typecheck, lint, full `npm test` with oasdiff 1.46 on PATH and `COMPAT_REQUIRE_OASDIFF=1`: 3750 passed, 1 skipped
- [x] Merge path: PR CI (`gates`, `action (self-test)`, `context-doctor`) before the merge; master CI on the merge commit read after it
