---
status: archived
roadmap_item: null
---

# Change: layers-hidden-changes-round-eight

Source: issue #178 (review loop). Important (round 8): three layers left out a change that needs action: an operation of `returnedBy` with a slash at its end was "not called", `STRIPE_SECRET_KEY` of a compose service counted as `Stripe:SecretKey`, and a project that moved to a version another project already had gave no finding.

Scope: `src/layers/error-codes/scope.ts`, `src/layers/config/scan-appsettings-source.ts`, `src/layers/dependencies`, the new `src/layers/source-comments.ts` for `outbound` and `error-codes`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each with the command line tool; the layers reported `safe` or nothing.
