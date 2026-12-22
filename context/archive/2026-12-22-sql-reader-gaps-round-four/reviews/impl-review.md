# Implementation review: sql-reader-gaps-round-four

Verdict: approved.

- The same check of older names closes a gap in the rename rule: a view dropped, created again and renamed away is reported (tested).
