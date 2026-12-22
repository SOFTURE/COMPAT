# Implementation review: sql-minor-findings-round-twelve

Verdict: approved.

- A `DELETE` of some ids, with another condition or after the insert keeps the insert `breaking`.
