import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseEfScript } from "../../../src/layers/sql-migrations/ef-script.js";

const fixture = (path: string) =>
  readFileSync(new URL(`../../fixtures/sql-migrations/${path}`, import.meta.url), "utf8");
const HISTORY = "__EFMigrationsHistory";

describe("parseEfScript", () => {
  it.each([
    ["postgres", "ef-postgres/revision.sql"],
    ["sqlserver", "ef-sqlserver/revision.sql"],
  ] as const)("gathers %s migrations in script order without bookkeeping", (dialect, path) => {
    const text = fixture(path);
    const parsed = parseEfScript(text, dialect, HISTORY);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.unguarded).toEqual([]);
    expect(parsed.value.migrations.map((migration) => migration.id)).toEqual([
      "20260901000000_Init",
      "20261001000000_AddFeatureFlags",
      "20261002000000_AddNotificationBroadcasts",
      "20261005073152_AddMissingPetBreeds",
    ]);
    const statements = parsed.value.migrations.flatMap((migration) => migration.statements);
    expect(statements.some((statement) => statement.sql.includes(HISTORY))).toBe(false);
    const lines = text.split("\n");
    for (const statement of statements) {
      expect(lines[statement.line - 1]?.trim().startsWith(statement.sql.split("\n")[0]?.trim() ?? "")).toBe(
        true,
      );
    }
  });

  it("reads a one-line SqlServer guard and a custom history table", () => {
    const text = [
      "IF NOT EXISTS(SELECT * FROM [dbo].[Migrations] WHERE [MigrationId] = N'A')",
      "BEGIN",
      "    DROP TABLE [Old];",
      "END;",
      "GO",
    ].join("\n");
    expect(parseEfScript(text, "sqlserver", "Migrations")).toEqual({
      ok: true,
      value: {
        migrations: [
          { id: "A", statements: [{ sql: "DROP TABLE [Old]", line: 3, offset: text.indexOf("DROP") }] },
        ],
        unguarded: [],
      },
    });
  });

  it.each(['"migration_id"', "migration_id"])("reads a guard on the snake_case column %s", (column) => {
    const guard = (sql: string) =>
      `DO $EF$\nBEGIN\n    IF NOT EXISTS(SELECT 1 FROM "__EFMigrationsHistory" WHERE ${column} = 'A') THEN\n    ${sql}\n    END IF;\nEND $EF$;\n`;
    const text = [
      'CREATE TABLE IF NOT EXISTS "__EFMigrationsHistory" (migration_id character varying(150) NOT NULL);',
      "START TRANSACTION;",
      guard("ALTER TABLE pets DROP COLUMN url;"),
      guard("INSERT INTO \"__EFMigrationsHistory\" (migration_id, product_version) VALUES ('A', '9.0.0');"),
      "COMMIT;",
    ].join("\n");
    const parsed = parseEfScript(text, "postgres", HISTORY);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(
      parsed.value.migrations.map(({ id, statements }) => [id, statements.map(({ sql }) => sql)]),
    ).toEqual([["A", ["ALTER TABLE pets DROP COLUMN url"]]]);
    expect(parsed.value.unguarded).toEqual([]);
  });

  it("returns no migrations for an empty script", () => {
    expect(parseEfScript(" \n", "postgres", HISTORY)).toEqual({
      ok: true,
      value: { migrations: [], unguarded: [] },
    });
  });

  it("fails when the script has no guard", () => {
    const parsed = parseEfScript("CREATE TABLE a (id int);", "postgres", HISTORY);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.error).toContain("--idempotent");
  });

  it("fails for a script of the other dialect", () => {
    expect(parseEfScript(fixture("ef-sqlserver/base.sql"), "postgres", HISTORY).ok).toBe(false);
  });

  it.each([
    ["postgres", "ef-postgres/base.sql", 'ALTER TABLE "Pets" DROP COLUMN "y";'],
    ["sqlserver", "ef-sqlserver/base.sql", "DROP TABLE [Pets];\nGO"],
  ] as const)("returns %s statements outside the guards", (dialect, path, appended) => {
    const text = `${fixture(path)}\n${appended}\n`;
    const parsed = parseEfScript(text, dialect, HISTORY);
    if (!parsed.ok) throw new Error(parsed.error);
    const line = text.split("\n").length - (dialect === "postgres" ? 1 : 2);
    expect(parsed.value.unguarded.map((statement) => [statement.sql, statement.line])).toEqual([
      [appended.split(";")[0], line],
    ]);
  });

  it("returns a SQL Server block appended after the last guard as unguarded", () => {
    const text = `${fixture("ef-sqlserver/base.sql")}\nIF EXISTS (SELECT 1 FROM [Orders])\nBEGIN\n    DROP TABLE [Orders];\nEND;\nGO\n`;
    const parsed = parseEfScript(text, "sqlserver", HISTORY);
    const original = parseEfScript(fixture("ef-sqlserver/base.sql"), "sqlserver", HISTORY);
    if (!parsed.ok || !original.ok) throw new Error("the script was not read");
    expect(parsed.value.migrations).toEqual(original.value.migrations);
    expect(parsed.value.unguarded.map((statement) => statement.sql)).toEqual([
      "IF EXISTS (SELECT 1 FROM [Orders])\nBEGIN\n    DROP TABLE [Orders]",
    ]);
  });

  it("keeps a guarded SQL Server block whole when a string in it has a GO line", () => {
    const guard =
      "IF NOT EXISTS (\n SELECT * FROM [__EFMigrationsHistory]\n WHERE [MigrationId] = N'1'\n)\nBEGIN\n";
    const parsed = parseEfScript(
      `${guard}INSERT INTO [T] ([N]) VALUES ('a\nGO\nb');\nDROP TABLE [X];\nEND;\nGO\n`,
      "sqlserver",
      HISTORY,
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.migrations[0]?.statements.map((statement) => statement.sql)).toEqual([
      "INSERT INTO [T] ([N]) VALUES ('a\nGO\nb')",
      "DROP TABLE [X]",
    ]);
    expect(parsed.value.unguarded).toEqual([]);
  });
});
