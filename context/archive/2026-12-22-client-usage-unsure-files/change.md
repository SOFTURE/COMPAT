---
status: archived
roadmap_item: null
---

# Change: client-usage-unsure-files

Source: issue #178 (review loop). Important (round 4): one common JSX line (`{tags.map((tag) => <Tag tag={tag} />)}`) hid the props of a component, so an optional prop read as always sent.

Scope: `src/layers/persisted-enums/tokenize.ts`, `src/layers/client-usage/read-typescript-client.ts`, `find-sent-literals.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with one screen component.
