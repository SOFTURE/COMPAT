# Implementation review: redact-secrets-stop-on-interrupt

Verdict: approved.

- `stop` never runs twice.
- Reviewed by the session that did not write the change.
