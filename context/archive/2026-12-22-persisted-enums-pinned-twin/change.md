---
status: archived
roadmap_item: null
---

# Change: persisted-enums-pinned-twin

Source: issue #178 (review loop). Important (round 5): an enum pinned with `file` was compared with another enum of the same name when its file declared it at one ref only, and a moved one failed the layer with a hint that could not help.

Scope: `src/layers/persisted-enums/persisted-enums-layer.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the CLI; the lookup fell back to every enum of that name.
