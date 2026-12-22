# Plan review: client-usage-url-helpers

Verdict: approved.

- Leaving out every bare `/` was refused: `[BASE, "pets", id].join("/")` fails today only because of its separator, and would turn `safe`.
