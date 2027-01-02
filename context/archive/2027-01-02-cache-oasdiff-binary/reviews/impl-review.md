# Implementation review: cache-oasdiff-binary

Verdict: approved.

- One step changed in `ci.yml`; `release.yml` is untouched and a test keeps its cache off.
- The version in `ci.yml`, the cache key and the version the CLI downloads are tied by a test.
- Cold run (a0227f7): `Install oasdiff` 21 and 22 s, the save at the end of the job 1 and 3 s.
