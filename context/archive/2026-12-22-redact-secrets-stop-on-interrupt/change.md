---
status: archived
roadmap_item: null
---

# Change: redact-secrets-stop-on-interrupt

Source: issue #178 (review loop). Minor findings: output of configured commands reached reports and log files with token values in it, and an interrupted run left the stack up.

Scope: `src/process/redact.ts`, `src/process/interrupt.ts`, `src/commands/check.ts`, behaviour and serve sources, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
