# Implementation review: openapi-body-enums-oasdiff-settings

Verdict: approved.

- The findings of about 6,700 pairs of schemas in four version combinations are the same as before, apart from the order in which oasdiff lists types and its notation of numbers: a new value of an integer enum reads `2.00`, as for a property.
- A new value in the response of a webhook is still `breaking`, although the client sends it there: oasdiff rates a property the same way.
