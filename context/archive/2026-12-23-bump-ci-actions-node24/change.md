---
status: archived
roadmap_item: null
---

# Change: bump-ci-actions-node24

Source: the coordinator, after PR #227: the CI jobs `gates` and `action (self-test)` and the release job `validate`
still warn that their actions run on the deprecated Node.js 20.

Scope: every `actions/*` pin that runs on Node.js 20, moved to its latest release on Node.js 24 and pinned by full
commit SHA, in `ci.yml`, `release.yml` and `action.yml`; the setup-node v7 follow-ups (no placeholder
`NODE_AUTH_TOKEN`, automatic package-manager cache); the README examples.
Out of scope: the package version (a bump publishes on merge), the oasdiff pin (a separate owner decision),
releasing, tagging, publishing or deploying.

## Notes
- frame skipped: the problem is a deprecation warning with a known fix.
