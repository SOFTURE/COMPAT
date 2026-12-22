# Plan review: postgres-psql-send-commands

Verdict: approved.

- A backslash in code is never valid SQL, and strings, quoted names, comments and dollar quotes are scanned before it.
