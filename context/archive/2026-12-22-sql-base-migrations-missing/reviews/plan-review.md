# Plan review: sql-base-migrations-missing

Verdict: approved.

- Classifying again without the downgrades also counts a renamed view or type and a required column added in two steps, which a check of each downgraded finding would miss.
