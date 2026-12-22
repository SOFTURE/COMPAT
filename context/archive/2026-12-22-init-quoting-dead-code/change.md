---
status: archived
roadmap_item: null
---

# Change: init-quoting-dead-code

Source: issue #178 (review loop). Minor findings: `init` wrote repository paths unquoted into commands, and some code was unused or duplicated.

Scope: `src/commands/init.ts`, `init-selection.ts`, `src/layers/port-url.ts`, `src/model/finding.ts`, `src/layers/openapi/oasdiff.ts`, `src/resolve/resolve-ref.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
