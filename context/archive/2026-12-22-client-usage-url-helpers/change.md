---
status: archived
roadmap_item: null
---

# Change: client-usage-url-helpers

Source: issue #178 (review loop). Important (round 14): a client with an ordinary helper that joins the base URL and a path in a variable called `url` or `path` (`BASE.endsWith("/") ? ... : BASE + path`) failed the whole client-usage layer on every release.

Scope: `src/layers/client-usage` (the new `separators.ts`, `read-typescript-client.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced six forms of the helper with the command line tool and the real oasdiff; `findUnreadUrls` took every string with a `/` in the initializer for a URL that no operation was read from.
