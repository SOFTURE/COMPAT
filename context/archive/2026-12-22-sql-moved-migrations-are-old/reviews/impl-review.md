# Implementation review: sql-moved-migrations-are-old

Verdict: approved.

- The table of tests found that two sources side by side with the same first file could take each other's folder; the source's own files are paired first and the folder with most equal files wins.
