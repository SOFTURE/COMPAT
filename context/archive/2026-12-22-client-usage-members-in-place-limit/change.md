---
status: archived
roadmap_item: null
---

# Change: client-usage-members-in-place-limit

Source: issue #178 (review loop). Minor (round 17): a function written in an object of the client (`petApi = { createPet: () => ... }`) counts as not called when the sources read another one by its name and also hand the object on (`Object.values(petApi)`); the README did not say so.

Scope: README.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: a build that follows these objects like those of `client-usage-objects-of-functions` was tried and measured.
