# Implementation review: client-usage-returned-paths

Verdict: approved.

- A key whose name holds no request function of the client keeps counting, since a fetcher may take the URL from it.
