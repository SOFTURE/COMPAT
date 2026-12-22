import { describe, expect, it } from "vitest";
import {
  matchStatement,
  RULE_CLASSES,
  type StatementMatch,
} from "../../../src/layers/sql-migrations/rules.js";
import type { SqlDialect } from "../../../src/sql/statements.js";

const NO_CONTEXT = { identityInsertTables: new Set<string>() };

function summarize(matches: StatementMatch[]): string[] {
  return matches.map((match) => {
    if (match.kind === "rule") return `${match.rule} ${match.class} ${match.object}`;
    if (match.kind === "identity-insert") return `identity-insert ${match.table.display}`;
    if (match.kind === "sequence-reset") {
      const next = match.next.kind === "value" ? match.next.value : match.next.kind;
      return `sequence-reset ${match.table.display}.${match.column} ${next}`;
    }
    return `nested ${match.sql.trim()}`;
  });
}

const match = (sql: string, dialect: SqlDialect = "postgres", context = NO_CONTEXT) =>
  summarize(matchStatement(sql, dialect, context));

describe("matchStatement T-SQL targets and computed columns", () => {
  it.each([
    ["UPDATE o SET a = 1, b = 2 FROM dbo.Orders o", "update-data needs-action dbo.Orders"],
    [
      "UPDATE [o] SET a = 1 FROM dbo.Users AS u INNER JOIN dbo.Orders AS [o] ON u.Id = o.UserId",
      "update-data needs-action dbo.Orders",
    ],
    ["DELETE FROM o FROM dbo.Orders o", "delete-data needs-action dbo.Orders"],
    ["DELETE o FROM dbo.Users u, dbo.Orders o", "delete-data needs-action dbo.Orders"],
    ["UPDATE Orders SET a = 1 FROM Orders INNER JOIN Users ON 1 = 1", "update-data needs-action Orders"],
    ["ALTER TABLE Emp ADD Name AS First + N' ' + Last PERSISTED NOT NULL", "add-column safe Emp.Name"],
    ["ALTER TABLE Emp ADD AsOf date NOT NULL", "add-required-column breaking Emp.AsOf"],
  ])("reads %s", (sql, expected) => {
    expect(match(sql, "sqlserver")).toEqual([expected]);
  });
});

describe("matchStatement rules", () => {
  const cases: [SqlDialect, string, string[]][] = [
    ["postgres", "CREATE SCHEMA IF NOT EXISTS system", ["create-schema safe system"]],
    ["sqlserver", "CREATE SCHEMA [system]", ["create-schema safe system"]],
    [
      "postgres",
      'CREATE TABLE system."FeatureFlags" ("Id" uuid NOT NULL)',
      ["create-table safe system.FeatureFlags"],
    ],
    ["postgres", 'CREATE UNLOGGED TABLE IF NOT EXISTS "Cache" (k text)', ["create-table safe Cache"]],
    ["postgres", 'ALTER TABLE "Pets" ADD "Note" text', ["add-column safe Pets.Note"]],
    ["postgres", 'ALTER TABLE "Pets" ADD "Rank" integer NOT NULL DEFAULT 0', ["add-column safe Pets.Rank"]],
    [
      "postgres",
      "ALTER TABLE pets ADD COLUMN IF NOT EXISTS id2 bigserial NOT NULL",
      ["add-column safe pets.id2"],
    ],
    ["sqlserver", "ALTER TABLE [Pets] ADD [Rank] int NOT NULL DEFAULT 0", ["add-column safe Pets.Rank"]],
    ["sqlserver", "ALTER TABLE Pets DROP FK_Pets_Owners, CK_Pets", []],
    [
      "sqlserver",
      "ALTER TABLE Pets\nDROP\n  COLUMN Url, Name",
      ["drop-column breaking Pets.Url", "drop-column breaking Pets.Name"],
    ],
    ["postgres", "ALTER TABLE pets DROP fk_url", ["drop-column breaking pets.fk_url"]],
    [
      "postgres",
      "INSERT INTO settings (key, value) VALUES ('a', 'b') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      ["update-data needs-action settings"],
    ],
    [
      "postgres",
      "INSERT INTO pets (id, name) SELECT id, name FROM old ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name",
      ["insert-explicit-id needs-action pets", "update-data needs-action pets"],
    ],
    [
      "postgres",
      "INSERT INTO settings (key, value) VALUES ('ON CONFLICT DO UPDATE', 'b') ON CONFLICT DO NOTHING",
      [],
    ],
    ["sqlserver", "ALTER TABLE [Pets] ADD [Total] AS ([A] + [B])", ["add-column safe Pets.Total"]],
    ["postgres", 'ALTER TABLE "Pets" ADD "Owner" text NOT NULL', ["add-required-column breaking Pets.Owner"]],
    [
      "sqlserver",
      "ALTER TABLE [X] ADD [a] int NULL, [b] int NOT NULL",
      ["add-column safe X.a", "add-required-column breaking X.b"],
    ],
    ["postgres", 'CREATE INDEX "IX_Pets_Name" ON "Pets" ("Name")', ["create-index safe Pets"]],
    ["postgres", "CREATE INDEX CONCURRENTLY ON ONLY pets (name)", ["create-index safe pets"]],
    [
      "sqlserver",
      "CREATE UNIQUE NONCLUSTERED INDEX [IX_Pets_Chip] ON [Pets] ([Chip]) WHERE [Chip] IS NOT NULL",
      ["add-unique-index needs-action Pets"],
    ],
    [
      "postgres",
      'ALTER TABLE "Pets" ADD CONSTRAINT "FK_Pets_Owners" FOREIGN KEY ("OwnerId") REFERENCES "Owners" ("Id")',
      ["add-constraint needs-action Pets"],
    ],
    [
      "sqlserver",
      "ALTER TABLE [Pets] WITH CHECK ADD CONSTRAINT [FK_Pets_Owners] FOREIGN KEY ([OwnerId]) REFERENCES [Owners] ([Id])",
      ["add-constraint needs-action Pets"],
    ],
    ["postgres", "ALTER TABLE pets ADD UNIQUE (chip)", ["add-constraint needs-action pets"]],
    ["sqlserver", "ALTER TABLE [Pets] ADD DEFAULT N'' FOR [Name]", []],
    ["sqlserver", "ALTER TABLE [Pets] ADD CONSTRAINT [DF_Pets_Rank] DEFAULT 0 FOR [Rank]", []],
    ["postgres", 'DROP TABLE "Legacy"', ["drop-table breaking Legacy"]],
    ["postgres", "DROP TABLE IF EXISTS a, b.c", ["drop-table breaking a", "drop-table breaking b.c"]],
    ["postgres", 'ALTER TABLE "Pets" DROP COLUMN "Old"', ["drop-column breaking Pets.Old"]],
    ["postgres", "ALTER TABLE pets DROP IF EXISTS old", ["drop-column breaking pets.old"]],
    [
      "sqlserver",
      "ALTER TABLE [Pets] DROP COLUMN [A], [B]",
      ["drop-column breaking Pets.A", "drop-column breaking Pets.B"],
    ],
    ["sqlserver", "ALTER TABLE [Pets] DROP CONSTRAINT [FK_x]", []],
    ["postgres", "DROP VIEW IF EXISTS report.v_pets", ["drop-object breaking report.v_pets"]],
    ["sqlserver", "DROP PROCEDURE [dbo].[GetPets]", ["drop-object breaking dbo.GetPets"]],
    ["postgres", 'ALTER TABLE "Pets" RENAME TO "Animals"', ["rename-table breaking Pets"]],
    ["sqlserver", "EXEC sp_rename N'[Pets]', N'Animals', N'OBJECT'", ["rename-table breaking Pets"]],
    ["sqlserver", "EXEC sp_rename N'[Pets]', N'Animals'", ["rename-table breaking Pets"]],
    ["sqlserver", "sp_rename 'dbo.Orders', 'Purchases'", ["rename-table breaking dbo.Orders"]],
    [
      "sqlserver",
      "sp_rename 'dbo.Orders.Total', 'Sum', 'COLUMN'",
      ["rename-column breaking dbo.Orders.Total"],
    ],
    ["sqlserver", "ALTER TABLE [T] ADD [V] rowversion NOT NULL", ["add-column safe T.V"]],
    ["sqlserver", "ALTER TABLE [dbo].[T] ADD [V] [timestamp] NOT NULL", ["add-column safe dbo.T.V"]],
    [
      "sqlserver",
      "ALTER TABLE T ADD\n\t[V] [sys].[RowVersion] NOT NULL, [W] [int] NOT NULL",
      ["add-column safe T.V", "add-required-column breaking T.W"],
    ],
    [
      "sqlserver",
      "ALTER TABLE T ADD [timestamp] [bigint] NOT NULL",
      ["add-required-column breaking T.timestamp"],
    ],
    ["postgres", 'ALTER TABLE t ADD COLUMN "id" "bigserial" NOT NULL', ["add-column safe t.id"]],
    ["postgres", "ALTER TABLE t ADD COLUMN at timestamp NOT NULL", ["add-required-column breaking t.at"]],
    ["postgres", "ALTER TABLE größen DROP COLUMN länge", ["drop-column breaking größen.länge"]],
    ["sqlserver", "EXEC(@sql)", ["unreadable-sql needs-action dynamic SQL"]],
    ["sqlserver", "EXEC sp_rename N'[PK_Pets]', N'PK_Animals'", []],
    ["sqlserver", "EXECUTE sp_rename N'[dbo].[tmp_ms_xx_constraint_PK_Pets1]', N'PK_Pets', N'OBJECT'", []],
    [
      "sqlserver",
      "EXECUTE sp_rename N'[dbo].[tmp_ms_xx_Pets]', N'Pets'",
      ["rename-table breaking dbo.tmp_ms_xx_Pets"],
    ],
    ["sqlserver", "EXEC sp_rename N'[Pets].[MyIndex]', N'Other', N'INDEX'", []],
    ["postgres", 'ALTER TABLE "Pets" RENAME COLUMN "Url" TO "Address"', ["rename-column breaking Pets.Url"]],
    ["postgres", 'ALTER TABLE "Pets" RENAME CONSTRAINT "a" TO "b"', []],
    [
      "sqlserver",
      "EXEC sp_rename N'[Pets].[Url]', N'Address', N'COLUMN'",
      ["rename-column breaking Pets.Url"],
    ],
    ["postgres", "ALTER TABLE pets SET SCHEMA archive", ["move-table breaking pets"]],
    ["postgres", "ALTER VIEW v_pets SET SCHEMA archive", ["drop-object breaking v_pets"]],
    ["postgres", "ALTER TYPE status SET SCHEMA archive", ["drop-object breaking status"]],
    ["postgres", "ALTER ROUTINE f(int) RENAME TO g", ["drop-object breaking f"]],
    ["postgres", "DROP ROUTINE IF EXISTS f(int)", ["drop-object breaking f"]],
    ["postgres", "DROP AGGREGATE total(int)", ["drop-object breaking total"]],
    ["postgres", "DROP FOREIGN TABLE remote_pets", ["drop-object breaking remote_pets"]],
    ["postgres", "ALTER VIEW v_pets RENAME COLUMN a TO b", ["unreadable-sql needs-action v_pets"]],
    ["postgres", "ALTER TYPE address DROP ATTRIBUTE street", ["unreadable-sql needs-action address"]],
    ["postgres", "ALTER TYPE address ADD ATTRIBUTE zip text", []],
    ["postgres", "ALTER VIEW v_pets ALTER COLUMN a SET DEFAULT 1", []],
    ["postgres", "SELECT id, now() INTO TEMP TABLE temp FROM pets", ["create-table safe temp"]],
    [
      "sqlserver",
      "SELECT TOP (5) *\nINTO [dbo].[Pets Copy]\nFROM dbo.Pets",
      ["create-table safe dbo.Pets Copy"],
    ],
    ["sqlserver", "SELECT 1 INSERT INTO dbo.Pets (Name) VALUES ('a')", []],
    ["sqlserver", "SELECT 'x INTO y' FROM dbo.Pets", []],
    [
      "postgres",
      "ALTER TABLE pets ADD COLUMN org int NOT NULL REFERENCES orgs (id) ON DELETE SET DEFAULT",
      ["add-required-column breaking pets.org"],
    ],
    [
      "postgres",
      "ALTER TABLE pets ADD COLUMN org int NOT NULL DEFAULT 1 REFERENCES orgs (id) ON DELETE SET DEFAULT",
      ["add-column safe pets.org"],
    ],
    [
      "postgres",
      "ALTER TABLE pets ADD COLUMN tags text[] NOT NULL DEFAULT ARRAY['a', 'b']::text[]",
      ["add-column safe pets.tags"],
    ],
    ["sqlserver", "ALTER SCHEMA [archive] TRANSFER [dbo].[Pets]", ["move-table breaking dbo.Pets"]],
    [
      "postgres",
      'ALTER TABLE "Pets" ALTER COLUMN "Age" TYPE bigint',
      ["change-column-type breaking Pets.Age"],
    ],
    ["postgres", "ALTER TABLE pets ALTER age SET DATA TYPE bigint", ["change-column-type breaking pets.age"]],
    [
      "sqlserver",
      "ALTER TABLE [Pets] ALTER COLUMN [Name] nvarchar(max) NOT NULL",
      ["alter-column breaking Pets.Name"],
    ],
    ["sqlserver", "ALTER TABLE [Pets] ALTER COLUMN [Name] ADD ROWGUIDCOL", []],
    ["postgres", 'ALTER TABLE "Pets" ALTER COLUMN "Name" SET NOT NULL', ["set-not-null breaking Pets.Name"]],
    [
      "postgres",
      'ALTER TABLE "Pets" ALTER COLUMN "Name" DROP NOT NULL',
      ["drop-not-null rollback-risk Pets.Name"],
    ],
    [
      "postgres",
      'ALTER TABLE "Pets" ALTER COLUMN "Name" DROP DEFAULT',
      ["drop-default needs-action Pets.Name"],
    ],
    ["postgres", "ALTER TABLE pets ALTER COLUMN name SET DEFAULT ''", []],
    ["postgres", "ALTER TYPE mood ADD VALUE 'meh'", ["enum-value-added rollback-risk mood"]],
    ["postgres", "ALTER TYPE mood RENAME VALUE 'sad' TO 'blue'", ["enum-value-renamed breaking mood"]],
    ["postgres", "TRUNCATE TABLE ONLY pets", ["truncate breaking pets"]],
    ["sqlserver", "TRUNCATE TABLE [Pets]", ["truncate breaking Pets"]],
    ["postgres", 'UPDATE "Pets" SET "Rank" = 0 WHERE "Rank" IS NULL', ["update-data needs-action Pets"]],
    ["sqlserver", "UPDATE TOP (100) [Pets] SET [Rank] = 0", ["update-data needs-action Pets"]],
    ["postgres", 'DELETE FROM "Pets" WHERE "Id" = 1', ["delete-data needs-action Pets"]],
    ["sqlserver", "DELETE [Pets] WHERE [Id] = 1", ["delete-data needs-action Pets"]],
    [
      "sqlserver",
      "MERGE INTO [Pets] AS t USING s ON t.Id = s.Id WHEN MATCHED THEN UPDATE SET Name = s.Name",
      ["merge-data needs-action Pets"],
    ],
    [
      "postgres",
      'ALTER TABLE "Pets" ADD "A" text, DROP COLUMN "B", ALTER COLUMN "C" SET NOT NULL',
      ["add-column safe Pets.A", "drop-column breaking Pets.B", "set-not-null breaking Pets.C"],
    ],
    [
      "postgres",
      'ALTER TABLE t ADD COLUMN c text COLLATE pg_catalog."default" NOT NULL',
      ["add-required-column breaking t.c"],
    ],
    [
      "sqlserver",
      "ALTER TABLE [t] ADD [c] nvarchar(10) NOT NULL CONSTRAINT [CK_c] CHECK ([c] <> N'default')",
      ["add-required-column breaking t.c"],
    ],
    ["postgres", 'ALTER TABLE t ADD COLUMN c "identity" NOT NULL', ["add-required-column breaking t.c"]],
    ["postgres", "ALTER TABLE t ADD COLUMN c text CHECK (c <> 'NOT NULL')", ["add-column safe t.c"]],
    [
      "sqlserver",
      "ALTER TABLE [Pets] DROP CONSTRAINT [DF_x], COLUMN [Name]",
      ["drop-column breaking Pets.Name"],
    ],
    [
      "sqlserver",
      "ALTER TABLE [Pets] DROP COLUMN [Name], CONSTRAINT [DF_x]",
      ["drop-column breaking Pets.Name"],
    ],
    [
      "postgres",
      "ALTER TABLE t ADD COLUMN sent_at date CHECK (state <> 'sent' OR sent_at IS NOT NULL)",
      ["add-column safe t.sent_at"],
    ],
    [
      "postgres",
      "ALTER TABLE t ADD COLUMN c numeric(10, 2) NOT NULL CHECK (c > 0)",
      ["add-required-column breaking t.c"],
    ],
    ["sqlserver", "ALTER TABLE t ADD Period int NOT NULL", ["add-required-column breaking t.Period"]],
    ["sqlserver", "ALTER TABLE t ADD PERIOD FOR SYSTEM_TIME (a, b)", []],
    ["sqlserver", "ALTER TABLE t DROP PERIOD FOR SYSTEM_TIME", []],
    ["sqlserver", "UPDATE STATISTICS dbo.Users", []],
    ["postgres", "UPDATE statistics SET a = 1", ["update-data needs-action statistics"]],
    ["sqlserver", "DROP TABLE Sales..Orders", ["drop-table breaking Sales.dbo.Orders"]],
    ["postgres", "ALTER VIEW IF EXISTS r.v RENAME TO w", ["drop-object breaking r.v"]],
    ["postgres", 'ALTER TYPE "Mood" RENAME TO "Mood_old"', ["drop-object breaking Mood"]],
    ["postgres", "ALTER FUNCTION f(int, numeric(1, 2)) RENAME TO g", ["drop-object breaking f"]],
    ["postgres", "ALTER VIEW v OWNER TO admin", []],
    ["postgres", "DROP DOMAIN email", ["drop-object breaking email"]],
    ["sqlserver", "DROP SYNONYM IF EXISTS dbo.Old", ["drop-object breaking dbo.Old"]],
    ["postgres", "DROP EXTENSION IF EXISTS citext", ["unreadable-sql needs-action citext"]],
    ["postgres", "ALTER SEQUENCE a_seq RENAME TO b_seq", ["unreadable-sql needs-action a_seq"]],
    ["postgres", "ALTER SEQUENCE a_seq OWNED BY t.id", []],
    ["postgres", "ALTER TABLE t DETACH PARTITION t_2025", ["unreadable-sql needs-action t"]],
    ["postgres", "ALTER TABLE t ALTER id DROP IDENTITY", ["drop-default needs-action t.id"]],
    [
      "postgres",
      "DROP VIEW IF EXISTS order_totals, report.order_lines CASCADE",
      ["drop-object breaking order_totals", "drop-object breaking report.order_lines"],
    ],
    [
      "postgres",
      "DROP FUNCTION f(int, text), g(numeric(10, 2))",
      ["drop-object breaking f", "drop-object breaking g"],
    ],
    ["sqlserver", "DROP VIEW a, b\nSELECT c, d FROM e", ["drop-object breaking a", "drop-object breaking b"]],
    ["sqlserver", "TRUNCATE TABLE a\nSELECT c, d FROM e", ["truncate breaking a"]],
    ["postgres", "DROP VIEW a, :b", ["drop-object breaking a", "unreadable-sql needs-action DROP VIEW"]],
    [
      "postgres",
      "TRUNCATE a, ONLY b.c RESTART IDENTITY CASCADE",
      ["truncate breaking a", "truncate breaking b.c"],
    ],
    ["postgres", "DROP TABLE ${schema}.sessions", ["drop-table breaking ${schema}.sessions"]],
    [
      "postgres",
      "ALTER TABLE ${prefix}users RENAME COLUMN ${old} TO b",
      ["rename-column breaking ${prefix}users.${old}"],
    ],
    ["sqlserver", "ALTER TABLE $schema$.Users DROP COLUMN Old", ["drop-column breaking $schema$.Users.Old"]],
    ["sqlserver", "TRUNCATE TABLE $(Schema).Users", ["truncate breaking $(Schema).Users"]],
    ["postgres", "ALTER TABLE :schema.users DROP COLUMN a", ["unreadable-sql needs-action ALTER TABLE"]],
    ["postgres", "DROP  VIEW :v", ["unreadable-sql needs-action DROP VIEW"]],
    ["postgres", "DROP VIEW IF EXISTS :v", ["unreadable-sql needs-action DROP VIEW"]],
    ["postgres", "DROP TABLE IF EXISTS :t", ["unreadable-sql needs-action DROP TABLE"]],
    ["postgres", "ALTER TABLE IF EXISTS ONLY :t DROP COLUMN a", ["unreadable-sql needs-action ALTER TABLE"]],
    ["postgres", "UPDATE :t SET a = 1", ["unreadable-sql needs-action UPDATE"]],
    ["postgres", "CREATE UNIQUE INDEX i ON :t (a)", ["unreadable-sql needs-action CREATE UNIQUE INDEX"]],
    [
      "postgres",
      "ALTER TABLE users DROP COLUMN :c",
      ["unreadable-sql needs-action ALTER TABLE ... DROP COLUMN"],
    ],
    ["sqlserver", "EXEC sp_rename @old, @new", ["unreadable-sql needs-action SP_RENAME"]],
    ["postgres", "CREATE TABLE :schema.t (id int)", []],
    ["postgres", "ALTER TYPE mood OWNER TO admin", []],
    ["sqlserver", "ALTER TABLE [Pets] CHECK CONSTRAINT [FK_x]", []],
    ["sqlserver", "INSERT,\nUPDATE ON [Pets] TO [app]", []],
    ["postgres", 'CREATE VIEW "v" AS SELECT 1', []],
    ["postgres", "SELECT 1", []],
    ["postgres", "SELECT setval('\"Breeds_Id_seq\"', 496)", ["sequence-reset Breeds.Id 497"]],
    [
      "postgres",
      'PERFORM setval(pg_get_serial_sequence(\'d."B"\', \'Id\'), GREATEST((SELECT MAX("Id") FROM d."B") + 1, 1), false)',
      ["sequence-reset d.B.Id after-max"],
    ],
    ["postgres", 'ALTER SEQUENCE d."B_Id_seq" RESTART WITH 10', ["sequence-reset d.B.Id 10"]],
    ["postgres", 'ALTER TABLE d."B" ALTER COLUMN "Id" RESTART WITH 10', ["sequence-reset d.B.Id 10"]],
    ["postgres", "SELECT setval('counter', 5)", []],
    ["postgres", "ALTER TABLE t ADD COLUMN c dynamic_part", ["unreadable-sql needs-action t.c"]],
    ["postgres", "ALTER TABLE t ADD COLUMN c text dynamic_part", ["unreadable-sql needs-action t.c"]],
    ["postgres", "ALTER TABLE t ADD COLUMN c dynamic_part NULL", ["add-column safe t.c"]],
    ["postgres", "ALTER TABLE t ADD COLUMN c dynamic_part NOT NULL DEFAULT 0", ["add-column safe t.c"]],
    ["postgres", "ALTER TABLE t ADD COLUMN c int DEFAULT dynamic_part", ["add-column safe t.c"]],
    ["postgres", "ALTER TABLE t ADD COLUMN c int REFERENCES dynamic_part (id)", ["add-column safe t.c"]],
    ["postgres", "ALTER TABLE t ADD COLUMN dynamic_part int", ["add-column safe t.dynamic_part"]],
    ["postgres", "START TRANSACTION", []],
    ["postgres", "END IF", []],
  ];

  it.each(cases)("%s: %s", (dialect, sql, expected) => {
    expect(match(sql, dialect)).toEqual(expected);
  });

  it("covers every rule id except the merged and derived ones", () => {
    const covered = new Set(cases.flatMap(([, , expected]) => expected.map((line) => line.split(" ")[0])));
    const derived = new Set(["insert-explicit-id", "object-redefined"]);
    expect(Object.keys(RULE_CLASSES).filter((id) => !covered.has(id) && !derived.has(id))).toEqual([]);
  });
});

describe("matchStatement explicit ids", () => {
  it("reads the id range of a multi-row insert", () => {
    const [found] = matchStatement(
      "INSERT INTO \"Breeds\" (\"Id\", \"Name\") VALUES (418, 'A'), (419, 'B, c'), (496, 'Z')",
      "postgres",
      NO_CONTEXT,
    );
    expect(found).toMatchObject({
      kind: "rule",
      rule: "insert-explicit-id",
      class: "needs-action",
      explicitIds: { column: "Id", rows: 3, range: { first: 418, last: 496 } },
    });
    expect(found?.kind === "rule" && found.message).toContain("max(Id) < 418");
  });

  it("states a precondition without a range for uuid ids", () => {
    const [found] = matchStatement(
      "INSERT INTO pets (id, name) VALUES ('7c9e6679-7425-40de-944b-e07fc1f90ae7', 'x')",
      "postgres",
      NO_CONTEXT,
    );
    expect(found?.kind === "rule" && found.message).toContain("explicit id values");
  });

  it("is silent for an insert without an id column", () => {
    expect(match("INSERT INTO pets (name) VALUES ('x')")).toEqual([]);
  });

  it("uses IDENTITY_INSERT when the id column is not called id", () => {
    const context = { identityInsertTables: new Set(["dbo.breeds"]) };
    expect(match("INSERT INTO [Breeds] ([BreedNo], [Name]) VALUES (1, N'x')", "sqlserver", context)).toEqual([
      "insert-explicit-id needs-action Breeds",
    ]);
  });

  it("reads ids of INSERT ... SELECT as unknown", () => {
    const [found] = matchStatement(
      "INSERT INTO pets (id, name) SELECT id, name FROM old",
      "postgres",
      NO_CONTEXT,
    );
    expect(found).toMatchObject({ explicitIds: { column: "id", rows: null, range: null } });
  });
});

describe("matchStatement on odd input", () => {
  // An ambiguous pattern takes longer than the test timeout for each of these.
  it.each([
    ["dots", `.${" .".repeat(200)}`],
    ["dots after EXEC", `EXEC .${" .".repeat(200)}`],
    ["name parts", `${"a . ".repeat(200)}x`],
  ])("reads a statement of %s without backtracking", (_, sql) => {
    expect(matchStatement(sql, "sqlserver", NO_CONTEXT)).toEqual([]);
  });

  it.each(["EXEC a . [b] . sp_rename 'x', @new", "dbo..sp_rename @old, 'y'"])(
    "still sees the renaming in %s",
    (sql) => {
      expect(match(sql, "sqlserver")).toEqual(["unreadable-sql needs-action SP_RENAME"]);
    },
  );
});

describe("matchStatement wrappers", () => {
  it("unwraps a conditional IDENTITY_INSERT and reads ON and OFF", () => {
    const sql =
      "IF EXISTS (SELECT * FROM [sys].[identity_columns] WHERE [name] IN (N'Id', N'Name') AND [object_id] = OBJECT_ID(N'[Breeds]'))\n    SET IDENTITY_INSERT [Breeds] ON";
    expect(match(sql, "sqlserver")).toEqual(["nested SET IDENTITY_INSERT [Breeds] ON"]);
    expect(matchStatement("SET IDENTITY_INSERT [Breeds] OFF", "sqlserver", NO_CONTEXT)).toMatchObject([
      { kind: "identity-insert", isEnabled: false },
    ]);
  });

  it("unwraps an EXEC literal behind an IF condition", () => {
    const [nested] = matchStatement(
      "IF SCHEMA_ID(N'system') IS NULL EXEC(N'CREATE SCHEMA [system];')",
      "sqlserver",
      NO_CONTEXT,
    );
    expect(nested).toEqual({ kind: "nested", sql: "EXEC(N'CREATE SCHEMA [system];')", offset: 32 });
    expect(match("EXEC(N'CREATE SCHEMA [system];')", "sqlserver")).toEqual([
      "nested CREATE SCHEMA [system];",
    ]);
  });

  it("unwraps a multi-line EXEC literal with escaped quotes", () => {
    expect(match("EXEC(N'INSERT INTO [Breeds] ([Id], [Name])\nVALUES (418, N''X'')')", "sqlserver")).toEqual([
      "nested INSERT INTO [Breeds] ([Id], [Name])\nVALUES (418, N'X')",
    ]);
  });

  it("reads concatenated dynamic SQL as far as its literals show it", () => {
    const sql = "IF @var0 IS NOT NULL EXEC(N'ALTER TABLE [Pets] DROP CONSTRAINT [' + @var0 + '];')";
    expect(matchStatement(sql, "sqlserver", NO_CONTEXT)).toEqual([
      { kind: "nested", sql: "EXEC(N'ALTER TABLE [Pets] DROP CONSTRAINT [' + @var0 + '];')", offset: 21 },
    ]);
    expect(match("EXEC(N'ALTER TABLE [Pets] DROP CONSTRAINT [' + @var0 + '];')", "sqlserver")).toEqual([
      "nested ALTER TABLE [Pets] DROP CONSTRAINT [dynamic_part];",
    ]);
  });

  it("reports a column whose definition only the database knows", () => {
    const sql = "EXECUTE format('ALTER TABLE %I ADD COLUMN %I %s', t, c, 'text NOT NULL')";
    const [nested] = matchStatement(sql, "postgres", { identityInsertTables: new Set(), isNested: true });
    expect(nested).toMatchObject({ kind: "nested" });
    expect(match((nested as { sql: string }).sql, "postgres")).toEqual([
      "unreadable-sql needs-action dynamic_part.dynamic_part",
    ]);
  });

  it("reads the statements that dynamic SQL shows next to one that no rule knows", () => {
    expect(match("EXEC('USE [' + @db + ']; ALTER TABLE T DROP COLUMN A')", "sqlserver")).toEqual([
      "nested USE [dynamic_part]; ALTER TABLE T DROP COLUMN A",
    ]);
    const nested = { ...NO_CONTEXT, isNested: true };
    expect(
      match("EXECUTE format('SET search_path TO %I; NOTIFY %I; DROP TABLE t', s, s)", "postgres", nested),
    ).toEqual([
      "nested SET search_path TO dynamic_part; NOTIFY dynamic_part; DROP TABLE t",
      "unreadable-sql needs-action dynamic SQL",
    ]);
    expect(match("EXECUTE 'NOTIFY ' || s", "postgres", nested)).toEqual([
      "unreadable-sql needs-action dynamic SQL",
    ]);
  });

  it("reads a dollar-quoted template of dynamic SQL", () => {
    const nested = { ...NO_CONTEXT, isNested: true };
    expect(
      match('EXECUTE format($f$ALTER TABLE %I DROP COLUMN "it\'s"$f$, t) USING $1', "postgres", nested),
    ).toEqual(['nested ALTER TABLE dynamic_part DROP COLUMN "it\'s"']);
    expect(match("EXECUTE $$DROP TABLE $$ || t", "postgres", nested)).toEqual([
      "nested DROP TABLE dynamic_part",
    ]);
  });

  it("reports a DO block whose body is a string", () => {
    expect(match("DO 'BEGIN DROP TABLE t; END'")).toEqual(["unreadable-sql needs-action dynamic SQL"]);
  });

  it("unwraps a T-SQL IF with a BEGIN block", () => {
    expect(match("IF OBJECT_ID(N'[x]') IS NULL BEGIN CREATE TABLE [x] ([id] int)", "sqlserver")).toEqual([
      "nested CREATE TABLE [x] ([id] int)",
    ]);
  });

  it("unwraps a PL/pgSQL IF ... THEN", () => {
    expect(
      match(
        "IF NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname = 'system') THEN\n        CREATE SCHEMA system",
      ),
    ).toEqual(["nested CREATE SCHEMA system"]);
  });

  it("unwraps the body of a DO block, with LANGUAGE before or after it", () => {
    expect(match("DO $$ BEGIN DROP TABLE t; END $$ LANGUAGE plpgsql")).toEqual(["nested DROP TABLE t;"]);
    expect(match("DO LANGUAGE plpgsql $x$ BEGIN DROP TABLE t; END $x$")).toEqual(["nested DROP TABLE t;"]);
  });

  it("unwraps ELSE, ELSIF and BEGIN wrappers and skips exception handlers", () => {
    expect(match("ELSIF x THEN DROP TABLE t")).toEqual(["nested DROP TABLE t"]);
    expect(match("ELSE DROP TABLE t")).toEqual(["nested DROP TABLE t"]);
    expect(match("BEGIN DROP TABLE t")).toEqual(["nested DROP TABLE t"]);
    expect(match("BEGIN TRANSACTION", "sqlserver")).toEqual([]);
    expect(match("EXCEPTION WHEN duplicate_object THEN null")).toEqual([]);
  });

  it("starts the body of a DO block at its BEGIN, not at the word in a comment", () => {
    expect(match("DO $$\n-- Begin with a check\nBEGIN DROP TABLE t; END $$")).toEqual([
      "nested DROP TABLE t;",
    ]);
  });

  it("unwraps a T-SQL statement on the line of its WHILE, ELSE or BEGIN TRANSACTION", () => {
    expect(match("WHILE 1 = 1 BEGIN DELETE TOP (9) FROM t END", "sqlserver")).toEqual([
      "nested DELETE TOP (9) FROM t",
    ]);
    expect(match("END ELSE DROP TABLE t", "sqlserver")).toEqual(["nested DROP TABLE t"]);
    expect(match("BEGIN TRAN DROP TABLE t", "sqlserver")).toEqual(["nested DROP TABLE t"]);
    expect(match("BEGIN TRANSACTION nightly", "sqlserver")).toEqual([]);
  });

  it("matches the common table expressions that change rows", () => {
    expect(
      match("WITH x AS (SELECT 1), m AS (DELETE FROM t RETURNING *) INSERT INTO a SELECT * FROM m"),
    ).toEqual(["nested DELETE FROM t RETURNING *", "nested INSERT INTO a SELECT * FROM m"]);
  });

  it("matches the statement after common table expressions", () => {
    expect(match("WITH x AS (SELECT 1), y (a) AS MATERIALIZED (SELECT (2)) UPDATE t SET a = 1")).toEqual([
      "nested UPDATE t SET a = 1",
    ]);
    expect(match("WITH x AS (SELECT 1) SELECT * FROM x")).toEqual(["nested SELECT * FROM x"]);
  });
});

describe("matchStatement ALTER TABLE actions", () => {
  const REPORTED: [SqlDialect, string, string[]][] = [
    // Postgres 18 has NOT NULL as a constraint of the table.
    ["postgres", "ADD CONSTRAINT c NOT NULL email NOT VALID", ["set-not-null breaking t.email"]],
    ["postgres", 'ADD CONSTRAINT "c" NOT NULL "Email" NO INHERIT', ["set-not-null breaking t.Email"]],
    ["postgres", "ADD NOT NULL email", ["set-not-null breaking t.email"]],
    ["postgres", "ADD NOT NULL email NOT VALID", ["set-not-null breaking t.email"]],
    [
      "postgres",
      "ADD COLUMN a int, ADD CONSTRAINT c NOT NULL email NOT VALID, DROP COLUMN b",
      ["add-column safe t.a", "set-not-null breaking t.email", "drop-column breaking t.b"],
    ],
    ["postgres", "ADD CONSTRAINT c FRESH (a)", ["unreadable-sql needs-action t"]],
    ["postgres", "ADD CONSTRAINT c NOT NULL :name", ["unreadable-sql needs-action t"]],
    ["postgres", "ALTER CONSTRAINT c ENFORCED", ["unreadable-sql needs-action t"]],
    ["postgres", "ALTER COLUMN a SET GENERATED ALWAYS", ["unreadable-sql needs-action t"]],
    ["postgres", "ALTER COLUMN a ADD GENERATED ALWAYS AS IDENTITY", ["unreadable-sql needs-action t"]],
    ["postgres", "ALTER COLUMN a SET EXPRESSION AS (b + 1)", ["unreadable-sql needs-action t"]],
    ["postgres", "ALTER COLUMN a DROP EXPRESSION", ["drop-default needs-action t.a"]],
    ["postgres", "ALTER COLUMN a SET DEFAULT NULL", ["drop-default needs-action t.a"]],
    ["postgres", "ENABLE ROW LEVEL SECURITY", ["unreadable-sql needs-action t"]],
    ["postgres", "FORCE ROW LEVEL SECURITY", ["unreadable-sql needs-action t"]],
    ["postgres", "NO INHERIT parent", ["unreadable-sql needs-action t"]],
    [
      "postgres",
      "DROP COLUMN a, ENABLE ROW LEVEL SECURITY",
      ["drop-column breaking t.a", "unreadable-sql needs-action t"],
    ],
    ["sqlserver", "ADD CONSTRAINT c CONNECTION (a TO b)", ["unreadable-sql needs-action t"]],
    ["sqlserver", "ADD INDEX i UNIQUE NONCLUSTERED (a)", ["add-unique-index needs-action t"]],
    ["sqlserver", "ADD INDEX i (a)", ["create-index safe t"]],
    ["sqlserver", "SWITCH PARTITION 1 TO t_old", ["unreadable-sql needs-action t"]],
    [
      "sqlserver",
      "ALTER COLUMN a ADD MASKED WITH (FUNCTION = 'default()')",
      ["unreadable-sql needs-action t"],
    ],
    // `Enable` is a column here, not an action.
    [
      "sqlserver",
      "ADD a int NULL, Enable bit NOT NULL",
      ["add-column safe t.a", "add-required-column breaking t.Enable"],
    ],
  ];

  it.each(REPORTED)("reports in %s: %s", (dialect, action, expected) => {
    expect(match(`ALTER TABLE t ${action}`, dialect)).toEqual(expected);
  });

  it.each<[SqlDialect, string]>([
    ["postgres", "VALIDATE CONSTRAINT c"],
    ["postgres", "ALTER CONSTRAINT c DEFERRABLE INITIALLY DEFERRED"],
    ["postgres", "ALTER CONSTRAINT c NOT ENFORCED"],
    ["postgres", "RENAME CONSTRAINT c TO d"],
    ["postgres", "DROP CONSTRAINT c, OWNER TO app"],
    ["postgres", "DISABLE TRIGGER ALL"],
    ["postgres", "ENABLE TRIGGER ALL"],
    ["postgres", "ENABLE ALWAYS TRIGGER tr"],
    ["postgres", "ENABLE REPLICA RULE r"],
    ["postgres", "DISABLE ROW LEVEL SECURITY"],
    ["postgres", "NO FORCE ROW LEVEL SECURITY"],
    ["postgres", "CLUSTER ON i"],
    ["postgres", "SET WITHOUT CLUSTER"],
    ["postgres", "SET ACCESS METHOD heap"],
    ["postgres", "SET TABLESPACE fast"],
    ["postgres", "SET LOGGED"],
    ["postgres", "SET UNLOGGED"],
    ["postgres", "SET (fillfactor = 70, autovacuum_enabled = false)"],
    ["postgres", "RESET (fillfactor)"],
    ["postgres", "INHERIT parent"],
    ["postgres", "OF some_type"],
    ["postgres", "NOT OF"],
    ["postgres", "OWNER TO app"],
    ["postgres", "REPLICA IDENTITY FULL"],
    ["postgres", "ATTACH PARTITION p FOR VALUES FROM (1) TO (2)"],
    ["postgres", "ALTER COLUMN a SET DEFAULT 0"],
    ["postgres", "ALTER a SET STATISTICS 500"],
    ["postgres", "ALTER COLUMN a SET STORAGE EXTERNAL"],
    ["postgres", "ALTER COLUMN a SET COMPRESSION lz4"],
    ["postgres", "ALTER COLUMN a SET (n_distinct = 5)"],
    ["postgres", "ALTER COLUMN a RESET (n_distinct)"],
    ["postgres", "ALTER COLUMN a ADD GENERATED BY DEFAULT AS IDENTITY"],
    ["postgres", "ALTER COLUMN a SET GENERATED BY DEFAULT SET START WITH 5"],
    ["postgres", "ALTER COLUMN a SET INCREMENT BY 2 SET NO MAXVALUE SET CACHE 5"],
    ["sqlserver", "CHECK CONSTRAINT [FK_a]"],
    ["sqlserver", "WITH CHECK CHECK CONSTRAINT ALL"],
    ["sqlserver", "NOCHECK CONSTRAINT ALL"],
    ["sqlserver", "ENABLE TRIGGER ALL"],
    ["sqlserver", "DISABLE TRIGGER tr"],
    ["sqlserver", "ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON)"],
    ["sqlserver", "REBUILD PARTITION = ALL WITH (DATA_COMPRESSION = PAGE)"],
    ["sqlserver", "SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h))"],
    ["sqlserver", "SET (LOCK_ESCALATION = TABLE)"],
    ["sqlserver", "ALTER INDEX i REBUILD WITH (BUCKET_COUNT = 8)"],
    ["sqlserver", "ALTER COLUMN a ADD PERSISTED"],
    ["sqlserver", "ALTER COLUMN a DROP MASKED"],
    ["sqlserver", "ADD CONSTRAINT df DEFAULT (0) FOR a"],
    ["sqlserver", "ADD PERIOD FOR SYSTEM_TIME (a, b)"],
    ["sqlserver", "CHECK CONSTRAINT fk\nGRANT SELECT, INSERT ON t TO app"],
  ])("gives no finding in %s for %s", (dialect, action) => {
    expect(match(`ALTER TABLE t ${action}`, dialect)).toEqual([]);
  });

  it("names the action that no rule judges", () => {
    const [found] = matchStatement(
      "ALTER TABLE t ALTER COLUMN a SET GENERATED ALWAYS",
      "postgres",
      NO_CONTEXT,
    );
    expect(found).toMatchObject({
      message:
        "changes t in a way that no rule judges (ALTER COLUMN a SET GENERATED ALWAYS): check by hand that old builds can still read and write its rows",
    });
  });

  it("does not read a Postgres action after a dropped or added column as one more column", () => {
    expect(match("ALTER TABLE t DROP COLUMN a, VALIDATE CONSTRAINT c")).toEqual(["drop-column breaking t.a"]);
    expect(match("ALTER TABLE t ADD COLUMN a int, OWNER TO app")).toEqual(["add-column safe t.a"]);
  });

  it("leaves an action that only the database knows to the dynamic SQL that builds it", () => {
    expect(match("ALTER TABLE t dynamic_part")).toEqual([]);
    expect(match("ALTER TABLE t ALTER COLUMN a dynamic_part")).toEqual([]);
    expect(match("ALTER TABLE t ADD COLUMN a int, dynamic_part")).toEqual([
      "add-column safe t.a",
      "unreadable-sql needs-action t",
    ]);
  });
});

describe("matchStatement names and actions that were read wrongly", () => {
  it.each<[SqlDialect, string]>([
    ["sqlserver", "ALTER TABLE t ADD Exclude bit NOT NULL"],
    ["postgres", "ALTER TABLE t ADD Exclude boolean NOT NULL"],
  ])("reads a column named Exclude in %s", (dialect, sql) => {
    expect(match(sql, dialect)).toEqual(["add-required-column breaking t.Exclude"]);
  });

  it.each([
    "ADD CONSTRAINT c EXCLUDE USING gist (a WITH &&)",
    "ADD EXCLUDE (a WITH =)",
    "ADD EXCLUDE USING gist (a WITH &&)",
  ])("still reads the exclusion constraint of %s", (action) => {
    expect(match(`ALTER TABLE t ${action}`)).toEqual(["add-constraint needs-action t"]);
  });

  it("names an unjudged action whose column is quoted", () => {
    const sql = 'ALTER TABLE "users" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (START WITH 1)';
    expect(matchStatement(sql, "postgres", NO_CONTEXT)).toMatchObject([
      { message: expect.stringContaining('(ALTER COLUMN "id" ADD GENERATED ALWAYS)') },
    ]);
  });

  it.each([
    ["ALTER FOREIGN TABLE f DROP COLUMN a", "drop-column breaking f.a"],
    ["ALTER FOREIGN TABLE IF EXISTS s.f RENAME COLUMN a TO b", "rename-column breaking s.f.a"],
    ["ALTER FOREIGN TABLE :f DROP COLUMN a", "unreadable-sql needs-action ALTER FOREIGN TABLE"],
    ["ALTER FOREIGN TABLE f RENAME TO g", "drop-object breaking f"],
    ["ALTER SEQUENCE order_no SET SCHEMA sales", "unreadable-sql needs-action order_no"],
    ["ALTER SEQUENCE IF EXISTS order_no RENAME TO no", "unreadable-sql needs-action order_no"],
  ])("reports %s", (sql, expected) => {
    expect(match(sql)).toEqual([expected]);
  });

  it("reports no id that the sequence gives", () => {
    expect(match("INSERT INTO t (id, a) VALUES (DEFAULT, 1), (default, 2)")).toEqual([]);
    expect(match("INSERT INTO t (id, a) VALUES (DEFAULT, 1) ON CONFLICT (a) DO UPDATE SET a = 2")).toEqual([
      "update-data needs-action t",
    ]);
    expect(
      matchStatement("INSERT INTO t (id, a) VALUES (DEFAULT, 1), (7, 2)", "postgres", NO_CONTEXT),
    ).toMatchObject([{ rule: "insert-explicit-id", explicitIds: { rows: 1, range: { first: 7, last: 7 } } }]);
    expect(match("INSERT INTO t (id, a) VALUES ('DEFAULT', 1)")).toEqual([
      "insert-explicit-id needs-action t",
    ]);
  });
});
