---
status: archived
roadmap_item: null
---

# Change: config-slash-comments-template-literal

Source: issue #178 (review loop). Important: with `comments: "slash"` the `//` of a URL inside a template literal started a comment, so keys on that line were not read.

Scope: `src/layers/config/comments.ts` (also used by message-contracts), tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the readers on a small input.
