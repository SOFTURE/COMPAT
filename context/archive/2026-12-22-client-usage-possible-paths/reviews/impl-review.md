# Implementation review: client-usage-possible-paths

Verdict: approved.

- Against the reader before round 14: 128 samples, no client that passed fails, and refinement is only lost where the client held a request that wrongly read as not called.
- 39 of 39 ways to write a request are right with the command line tool; before, none was.
