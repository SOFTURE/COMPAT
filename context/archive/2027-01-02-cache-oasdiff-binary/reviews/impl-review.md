# Implementation review: cache-oasdiff-binary

Verdict: approved.

- One step changed in `ci.yml`; `release.yml` is untouched and a test keeps its cache off.
- The version in `ci.yml`, the cache key and the version the CLI downloads are tied by a test.
- Cold run (a0227f7): `Install oasdiff` 21 and 22 s, the save at the end of the job 1 and 3 s.
- Warm run (6a1a6e1): restore and `Install oasdiff` together 4 and 7 s instead of 23 s; the jobs took 81 and 74 s instead of 101 and 86 s.
- A job is billed per started minute, so a job that stays between one and two minutes still counts as two: the gain is
  waiting time more than minutes.
