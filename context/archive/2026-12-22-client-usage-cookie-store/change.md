---
status: archived
roadmap_item: null
---

# Change: client-usage-cookie-store

Source: issue #178 (review loop). Minor (round 16): `cookies().get("stores")` read as a request, since only the name right in front of the `.` was looked at.

Scope: `src/layers/client-usage/read-typescript-client.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: found by the review with a differential run of the client reader.
