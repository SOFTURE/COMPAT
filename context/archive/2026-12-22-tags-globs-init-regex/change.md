---
status: archived
roadmap_item: null
---

# Change: tags-globs-init-regex

Source: issue #178 (review loop). Minor findings: `latest-tag` ranked a prerelease above its release, an unclosed `{` in a glob was a layer crash, and one `init` pattern was quadratic.

Scope: `src/resolve/resolve-ref.ts`, `src/git/glob.ts`, the layers' `config.ts`, `src/commands/init-selection.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
