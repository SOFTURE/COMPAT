# Plan review: client-usage-names-in-text

Verdict: approved.

- Counting every string that is called like a request would keep unused operations with ordinary names (`login`, `search`), so the strings wait for a read by a key.
