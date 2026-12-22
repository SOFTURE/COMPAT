# Implementation review: client-usage-url-helpers

Verdict: approved.

- Left: a `/` put in by a regular expression (`url.replace(/\/+/g, "/")`) still fails the layer. Calls from the client's own sources are not read for relative paths, as before.
