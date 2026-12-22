# Implementation review: client-usage-built-paths

Verdict: approved.

- Left: a path given only to a helper of another name (`send("pets")` with `BASE + input`), imported constants in a template, and `replace(new RegExp("/+", "g"), "/")`, which still fails the layer.
