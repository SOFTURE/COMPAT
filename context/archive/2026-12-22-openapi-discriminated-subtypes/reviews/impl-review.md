# Implementation review: openapi-discriminated-subtypes

Verdict: approved.

- Inheriting from the base type is left as it is, so the copies hold no new cycles.
