# Implementation review: client-usage-zod-optional-calls

Verdict: approved.

- The other zod 4.6.7 methods that accept a missing value or null (optional, nullable, nullish, default, catch) were handled before. The rollback view and the enum branches, run end to end in the same pass, gave no wrong result.
