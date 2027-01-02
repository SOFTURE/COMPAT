# Research: release-gates-only-when-pending

- `release.yml` `validate`: "Check what is not released yet" sets `release`. The publish jobs already run only on
  `release == 'true'`; the gates, pack and upload ran always (51 of 54 runs in the busy week released nothing).
- **Unknown settled:** the `package` artifact is read only by `github-release` in the same workflow (`grep -rn
  "name: package"`), and that job is skipped when nothing is released.
- **Fail-safe:** `npm view` or `gh release view` failing for any reason, a network error included, sets `true`, so the
  gates run.
- `ci.yml` runs the same gates on every push to `master`.
