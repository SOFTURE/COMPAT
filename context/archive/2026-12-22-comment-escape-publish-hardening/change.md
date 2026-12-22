---
status: archived
roadmap_item: null
---

# Change: comment-escape-publish-hardening

Source: issue #178 (review loop). Minor findings: hardening of the report comment, of Markdown escaping and of the publish jobs.

Scope: `action.yml`, `.github/workflows/release.yml`, `src/report/markdown.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
