# Implementation review: postgres-psql-send-commands

Verdict: approved.

- The first version read only the rows of a statement before `\gexec` and lost the statement itself; the comparison of the builds showed it, and a common table expression that deletes rows now covers it.
