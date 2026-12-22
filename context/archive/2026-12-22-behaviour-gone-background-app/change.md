---
status: archived
roadmap_item: null
---

# Change: behaviour-gone-background-app

Source: issue #178 (review loop). Important (round 3): a background app that crashed on start went unnoticed when something else answered on its address, and the tests ran against that.

Scope: `src/layers/behaviour/stack-run.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the built CLI.
