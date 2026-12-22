# Plan review: openapi-untyped-values-and-inherited-keys

Verdict: approved.

- A union with keys against the same one without them is still paired by name, so a generator that starts to write the discriminator is no break.
