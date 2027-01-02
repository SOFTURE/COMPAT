# Implementation review: ci-usage-report

Verdict: approved.

- Diff: the script and its test, `ci-usage.yml`, `scripts` added to the type check and the linter, this archive folder
  and the queued roadmap. `ci.yml`, `release.yml`, `roadmap-sync.yml` and `context/state.json` are untouched.
- Inputs reach the shell through `env`, never through `${{ }}` inside a script; permissions are read-only except `issues`.
- `package.json` `files` is `dist`, so the script is not published.
- Jobs still running are left out of a report; a window above 1000 runs fails with a message instead of undercounting.
