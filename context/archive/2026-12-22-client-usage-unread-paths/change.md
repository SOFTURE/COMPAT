---
status: archived
roadmap_item: null
---

# Change: client-usage-unread-paths

Source: issue #178 (review loop). Important (round 5): a path the client reader did not recognise (`/odata/Products({key})`, any other character it had no place for) was dropped without a word, and its operation read as not called.

Scope: `src/layers/client-usage/read-typescript-client.ts`, tests, README.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the real oasdiff: the gate passed on a changed response of an OData entity that an axios client and openapi-typescript `paths` call.
