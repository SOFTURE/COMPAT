# Implementation review: openapi-one-name-per-type

Verdict: approved.

- The same spec takes 1.3 s now and 100 types with 8 references 3.5 s (stopped after 50 s before); a change behind recursive types is no longer repeated for every wrapper (481 findings instead of 3571).
