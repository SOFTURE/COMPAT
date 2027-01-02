# Plan: lower-ci-usage-threshold

Input: change.md, research.md. Complexity: small.

## Goal
The default threshold is 200 minutes per 7 days wherever it is set.

## Risks and rollback
- The roadmap's own pull requests took about 100 minutes on 2027-01-02, so the first weekly reports may exceed 200 once.
  Rollback: the former number.

## Progress

### Phase 1: Threshold

#### Automated
- [x] 1.1 The workflow input, its scheduled value and the script default read 200
- [x] 1.2 Gates green (typecheck, lint, test)
