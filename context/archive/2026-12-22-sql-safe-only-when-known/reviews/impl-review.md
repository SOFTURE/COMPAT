# Implementation review: sql-safe-only-when-known

Verdict: approved.

- Releases of several EF Core, drizzle and Flyway migrations gave no new breaking finding; one false alarm on a table moved to another schema is gone.
