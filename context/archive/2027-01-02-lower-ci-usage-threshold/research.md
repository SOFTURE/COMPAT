# Research: lower-ci-usage-threshold

- Before: 121 minutes for 6 package merges, about 20 each (`context/archive/2027-01-02-ci-usage-report/research.md`).
- After, estimated from the jobs seen on 2027-01-02: 8 on the pull request (gates 2 + 2, self-test 1, doctor 1, CodeQL 2)
  and 6 on `master` (lookup, doctor, `validate`, roadmap-sync 1 each, CodeQL 2), about 14 per merge, or 84 per 6.
- 300 x 84 / 121 = 208. Ordinary weeks before the savings took 52 to 162, so 200 stays above them.
