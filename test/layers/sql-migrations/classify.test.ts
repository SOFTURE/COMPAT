import { describe, expect, it } from "vitest";
import {
  applyAccept,
  type ClassifiedFinding,
  classifyMigrations,
  findUnprovenSafe,
  getBaseExplicitIds,
  getCreatedColumns,
  getCreatedObjects,
  getCreatedTables,
  getNamedDefaults,
  type Migration,
} from "../../../src/layers/sql-migrations/classify.js";
import { ObjectList } from "../../../src/layers/sql-migrations/object-list.js";
import { type SqlDialect, splitStatements } from "../../../src/sql/statements.js";

const REVISION = { side: "revision" as const, ref: "v2", commit: "c".repeat(40) };

function migration(id: string, sql: string, dialect: SqlDialect = "postgres"): Migration {
  return { id, path: `db/${id}.sql`, statements: splitStatements(sql, dialect) };
}

function classify(
  migrations: Migration[],
  options: { dialect?: SqlDialect; baseTables?: string[]; baseObjects?: ObjectList } = {},
): ClassifiedFinding[] {
  return classifyMigrations({
    sourceName: "app",
    dialect: options.dialect ?? "postgres",
    migrations,
    baseTables: new Set(options.baseTables ?? []),
    baseObjects: options.baseObjects ?? new ObjectList(),
    revision: REVISION,
  });
}

const summary = (items: ClassifiedFinding[]) =>
  items.map(({ finding }) => `${finding.id} ${finding.class} ${finding.subject}`);

describe("classifyMigrations", () => {
  it.each<[string, SqlDialect, string, string[]]>([
    [
      "joins literals with nothing but a concatenation between them",
      "sqlserver",
      "EXEC('ALTER TABLE dbo.T ' +\n  N'DROP COLUMN c')",
      ["drop-column breaking 0002: dbo.T.c"],
    ],
    [
      "joins a literal terminator to the statement before it",
      "postgres",
      "DO $$ BEGIN EXECUTE 'ALTER TABLE ' || t || ' ADD COLUMN a timestamptz' || ';'; END $$;",
      ["add-column safe 0002: dynamic_part.a"],
    ],
    [
      "reads the escapes of a Postgres string",
      "postgres",
      "DO $$ BEGIN EXECUTE 'ALTER TABLE a' || E'\\n' || 'DROP COLUMN b'; EXECUTE E'-- it\\'s gone\\nDROP TABLE c'; END $$;",
      ["drop-column breaking 0002: a.b", "drop-table breaking 0002: c"],
    ],
    [
      "reads what a labelled loop or block runs",
      "postgres",
      "DO $$ BEGIN\n<<batch>>\nLOOP\n  DELETE FROM a WHERE b;\n  EXIT batch WHEN NOT FOUND;\nEND LOOP batch;\n<< x >> FOR i IN 1..2 LOOP DROP TABLE c; END LOOP;\nEND $$;",
      ["delete-data needs-action 0002: a", "drop-table breaking 0002: c"],
    ],
    [
      "finds the THEN after a CASE in the condition",
      "postgres",
      "DO $$ BEGIN IF EXISTS (SELECT 1 FROM x WHERE CASE WHEN a THEN b END) THEN DROP TABLE q; ELSIF (SELECT CASE WHEN a THEN b END) = 'then' THEN\n DROP TABLE \"r\"; END IF; END $$;",
      ["drop-table breaking 0002: q", "drop-table breaking 0002: r"],
    ],
    [
      "gives no finding for changes of a foreign table that the release creates",
      "postgres",
      "CREATE FOREIGN TABLE f (a int) SERVER s; ALTER FOREIGN TABLE f DROP COLUMN a; ALTER FOREIGN TABLE old DROP COLUMN a;",
      ["drop-column breaking 0002: old.a"],
    ],
    [
      "keeps a part that only the database knows between two literals",
      "sqlserver",
      "EXEC('DROP TABLE a' + @b + 'c')",
      ["drop-table breaking 0002: adynamic_partc"],
    ],
    [
      "does not read the name of a column of the result as SQL",
      "postgres",
      "SELECT 'ALTER TABLE users ADD COLUMN a int' AS stmt WHERE true \\gexec\nSELECT 'DROP TABLE ' || 'b' \"q\" \\gexec",
      ["add-column safe 0002: users.a", "drop-table breaking 0002: b"],
    ],
    [
      "reads every column and every branch of a union that psql runs",
      "postgres",
      "SELECT 'ANALYZE a', 'ALTER TABLE users DROP COLUMN b' FROM x UNION ALL SELECT 'ANALYZE b', 'DROP TABLE c' FROM y \\gexec",
      ["drop-column breaking 0002: users.b", "drop-table breaking 0002: c"],
    ],
    [
      "reports a rename whose return code the script keeps",
      "sqlserver",
      "DECLARE @rc int\nEXEC @rc = sp_rename 'dbo.X', 'Y'\nEXEC @rc = sp_rename @old, @new",
      ["rename-table breaking 0002: dbo.X", "unreadable-sql needs-action 0002: SP_RENAME"],
    ],
    [
      "reads sp_executesql whose return code the script keeps",
      "sqlserver",
      "EXEC @rc = sp_executesql N'DROP TABLE dbo.X'",
      ["drop-table breaking 0002: dbo.X"],
    ],
    [
      "reports rules that a domain gets, unless these migrations create it",
      "postgres",
      [
        "CREATE DOMAIN fresh AS text;",
        "ALTER DOMAIN fresh SET NOT NULL;",
        "ALTER DOMAIN app.email SET NOT NULL;",
        "ALTER DOMAIN zip ADD CONSTRAINT c CHECK (VALUE <> '');",
        "ALTER DOMAIN zip DROP NOT NULL;",
        "ALTER DOMAIN zip VALIDATE CONSTRAINT c;",
      ].join("\n"),
      ["add-constraint needs-action 0002: app.email", "add-constraint needs-action 0002: zip"],
    ],
  ])("%s", (_, dialect, sql, expected) => {
    expect(summary(classify([migration("0002", sql, dialect)], { dialect }))).toEqual(expected);
  });

  it("reports a line that runs another file, and the statements around it", () => {
    const psql =
      "BEGIN;\n\\ir ../sql/it's.sql\nALTER TABLE t ADD a int;\n-- \\i no.sql\n\\if :x\n\\i b.sql\n\\endif\n";
    expect(
      classify([migration("0002", psql)]).map(({ object, finding }) => [
        finding.id,
        object,
        finding.evidence[0]?.line,
      ]),
    ).toEqual([
      ["unreadable-sql", "../sql/it's.sql", 2],
      ["add-column", "t.a", 3],
      ["unreadable-sql", "b.sql", 6],
    ]);
    const sqlcmd = ':setvar Db "Shop"\r\n:r .\\a.sql\r\n:r .\\b.sql\r\nGO\r\nDROP TABLE c\r\n';
    expect(summary(classify([migration("0002", sqlcmd, "sqlserver")], { dialect: "sqlserver" }))).toEqual([
      "unreadable-sql needs-action 0002: .\\a.sql",
      "unreadable-sql needs-action 0002: .\\b.sql",
      "drop-table breaking 0002: c",
    ]);
  });

  it("reports a Postgres 18 NOT NULL constraint on an older table only", () => {
    const items = classify([
      migration(
        "0002",
        [
          "CREATE TABLE fresh (email text);",
          "ALTER TABLE fresh ADD CONSTRAINT fresh_email NOT NULL email;",
          "ALTER TABLE users ADD CONSTRAINT users_email NOT NULL email NOT VALID;",
          "ALTER TABLE users VALIDATE CONSTRAINT users_email;",
        ].join("\n"),
      ),
    ]);
    expect(summary(items)).toEqual([
      "create-table safe 0002: fresh",
      "set-not-null safe 0002: fresh.email",
      "set-not-null breaking 0002: users.email",
    ]);
  });

  it("makes indexes and foreign keys on a table created by the new migrations safe", () => {
    const items = classify([
      migration(
        "0002",
        [
          'CREATE TABLE "Flags" ("Id" uuid NOT NULL, "Key" text NOT NULL);',
          'CREATE UNIQUE INDEX "IX_Flags_Key" ON "Flags" ("Key");',
          'ALTER TABLE "Flags" ADD CONSTRAINT "FK_x" FOREIGN KEY ("Id") REFERENCES "Owners" ("Id");',
          'CREATE UNIQUE INDEX "IX_Owners_Mail" ON "Owners" ("Mail");',
        ].join("\n"),
      ),
    ]);
    expect(summary(items)).toEqual([
      "create-table safe 0002: Flags",
      "add-unique-index safe 0002: Flags",
      "add-constraint safe 0002: Flags",
      "add-unique-index needs-action 0002: Owners",
    ]);
    expect(items[1]?.finding.message).toBe(
      "adds a unique index on Flags; the table is created by these migrations, so no old build uses it",
    );
    expect(items[3]?.finding.evidence).toEqual([{ ...REVISION, path: "db/0002.sql", line: 4 }]);
  });

  it("reports breaking statements after a leading Postgres function definition", () => {
    const sql = [
      "CREATE FUNCTION touch() RETURNS trigger AS $$",
      "BEGIN NEW.at = now(); RETURN NEW; END;",
      "$$ LANGUAGE plpgsql;",
      "ALTER TABLE users DROP COLUMN name;",
      "DROP TABLE orders;",
    ].join("\n");
    expect(summary(classify([migration("0002", sql)]))).toEqual([
      "drop-column breaking 0002: users.name",
      "drop-table breaking 0002: orders",
    ]);
  });

  it.each([
    [
      "after an ALTER TABLE",
      "ALTER TABLE Users ADD Nick nvarchar(50) NULL\nDROP TABLE Orders\nGO",
      ["add-column safe 0002: Users.Nick 1", "drop-table breaking 0002: Orders 2"],
    ],
    [
      "after a CREATE TABLE",
      "CREATE TABLE Foo (Id int NOT NULL)\n\nDROP TABLE Orders",
      ["create-table safe 0002: Foo 1", "drop-table breaking 0002: Orders 3"],
    ],
    [
      "in a transaction",
      "SET XACT_ABORT ON\nBEGIN TRANSACTION\nALTER TABLE Users DROP COLUMN Name;\nCOMMIT",
      ["drop-column breaking 0002: Users.Name 3"],
    ],
    [
      "in a TRY block",
      "BEGIN TRY\n  DROP TABLE A\n  DROP TABLE B\nEND TRY\nBEGIN CATCH\n  THROW\nEND CATCH",
      ["drop-table breaking 0002: A 2", "drop-table breaking 0002: B 3"],
    ],
    [
      "in an IF block",
      "IF NOT EXISTS (SELECT 1 FROM x)\nBEGIN\n ALTER TABLE a ADD b int NULL\n ALTER TABLE c DROP COLUMN d\nEND\nELSE\n DROP TABLE e",
      ["add-column safe 0002: a.b 3", "drop-column breaking 0002: c.d 4", "drop-table breaking 0002: e 7"],
    ],
    [
      "in an EXEC literal",
      "EXEC(N'ALTER TABLE a ADD b int NULL\nDROP TABLE c')",
      ["add-column safe 0002: a.b 1", "drop-table breaking 0002: c 2"],
    ],
  ])("reads T-SQL statements without semicolons %s", (_, sql, expected) => {
    const items = classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" });
    expect(items.map(({ finding }, i) => `${summary(items)[i]} ${finding.evidence[0]?.line}`)).toEqual(
      expected,
    );
  });

  it("does not split T-SQL statements whose clauses start a line", () => {
    const sql = [
      "ALTER TABLE t",
      "DROP COLUMN a",
      "ALTER TABLE t",
      "ALTER COLUMN b int NULL",
      "MERGE INTO m USING s ON m.Id = s.Id",
      "WHEN MATCHED THEN",
      "  UPDATE SET N = CASE WHEN 1 = 1 THEN 2",
      "  END;",
      "GO",
      "CREATE PROCEDURE p AS",
      "DROP TABLE x",
    ].join("\n");
    expect(summary(classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" }))).toEqual([
      "drop-column breaking 0002: t.a",
      "alter-column breaking 0002: t.b",
      "merge-data needs-action 0002: m",
    ]);
  });

  it.each<[string, SqlDialect, string[]]>([
    ["EXEC sp_executesql N'DROP TABLE [Orders]'", "sqlserver", ["drop-table breaking 0002: Orders"]],
    [
      "EXEC sys.sp_executesql @stmt = N'ALTER TABLE T DROP COLUMN a', N'@x int', @x = 1",
      "sqlserver",
      ["drop-column breaking 0002: T.a"],
    ],
    [
      "EXEC(N'DROP TABLE [' + @schema + N'].[Orders]')",
      "sqlserver",
      ["drop-table breaking 0002: dynamic_part.Orders"],
    ],
    ["EXEC(@sql)", "sqlserver", ["unreadable-sql needs-action 0002: dynamic SQL"]],
    ["EXEC sp_executesql @sql", "sqlserver", ["unreadable-sql needs-action 0002: dynamic SQL"]],
    ["EXEC(N'ALTER TABLE T ' + @action)", "sqlserver", ["unreadable-sql needs-action 0002: dynamic SQL"]],
    ["IF @v IS NOT NULL EXEC(N'ALTER TABLE [T] DROP CONSTRAINT [' + @v + '];')", "sqlserver", []],
    [
      "EXEC(N'ALTER TABLE [T] SET (SYSTEM_VERSIONING = ON (HISTORY_TABLE = [' + @schema + '].[H]))')",
      "sqlserver",
      [],
    ],
    [
      `${"IF 1 = 1 BEGIN ".repeat(25)} DROP TABLE x`,
      "sqlserver",
      ["unreadable-sql needs-action 0002: dynamic SQL"],
    ],
    ["EXEC dbo.RefreshCache @full = 1", "sqlserver", []],
    [
      "DO $$ BEGIN EXECUTE format('ALTER TABLE %I DROP COLUMN name', t); END $$",
      "postgres",
      ["drop-column breaking 0002: dynamic_part.name"],
    ],
    [
      "DO $$ BEGIN FOR r IN SELECT 1 LOOP EXECUTE 'DROP TABLE ' || r.name; END LOOP; END $$",
      "postgres",
      ["drop-table breaking 0002: dynamic_part"],
    ],
    [
      "DO $$ BEGIN IF a THEN IF b THEN IF c THEN EXECUTE 'DROP TABLE x'; END IF; END IF; END IF; END $$",
      "postgres",
      ["drop-table breaking 0002: x"],
    ],
    ["DO $$ BEGIN EXECUTE stmt; END $$", "postgres", ["unreadable-sql needs-action 0002: dynamic SQL"]],
    [
      "DO $$ BEGIN EXECUTE format('CREATE INDEX %I ON t (a)', n); END $$",
      "postgres",
      ["create-index safe 0002: t"],
    ],
    ["EXECUTE prepared_statement", "postgres", []],
  ])("reads dynamic SQL: %s", (sql, dialect, expected) => {
    expect(summary(classify([migration("0002", sql, dialect)], { dialect }))).toEqual(expected);
  });

  it("reports a type change next to an identity restart in one ALTER TABLE", () => {
    const sql = "ALTER TABLE t ALTER COLUMN a TYPE bigint, ALTER COLUMN id RESTART WITH 10;";
    expect(summary(classify([migration("0002", sql)]))).toEqual(["change-column-type breaking 0002: t.a"]);
  });

  it("does not read a schema dropped with CASCADE and created again as redefined", () => {
    const recreated = (drop: string) =>
      summary(classify([migration("0002", `${drop}; CREATE SCHEMA app;`)]))[0];
    expect(recreated("DROP SCHEMA app CASCADE")).toBe("drop-object breaking 0002: app");
    expect(recreated("DROP SCHEMA app")).toBe("object-redefined needs-action 0002: app");
  });

  it("reports statements after psql commands and COPY data", () => {
    const sql = [
      "\\set ON_ERROR_STOP on",
      "DROP TABLE users;",
      "COPY public.authors (id, name) FROM stdin;",
      "1\tO'Brien",
      "\\.",
      "ALTER TABLE legacy DROP COLUMN name;",
    ].join("\n");
    expect(summary(classify([migration("0002", sql)]))).toEqual([
      "drop-table breaking 0002: users",
      "drop-column breaking 0002: legacy.name",
    ]);
  });

  it.each(["\\g", "\\gx", "\\gset", "\\gset next_", "\n\\gexec"])(
    "reports the statement after a query that psql sends with %j",
    (send) => {
      const sql = `SELECT 'CREATE ROLE app' AS a WHERE NOT EXISTS (SELECT FROM pg_roles)${send}\nALTER TABLE users\n  DROP COLUMN email;`;
      const [finding, ...others] = classify([migration("0002", sql)]);
      expect(finding?.finding).toMatchObject({ id: "drop-column", subject: "0002: users.email" });
      expect(finding?.finding.evidence[0]?.line).toBe(sql.split("\n").length - 1);
      expect(others).toEqual([]);
    },
  );

  it("reads the statements that psql runs from the rows of a query", () => {
    const sql = [
      "SELECT 'DROP TABLE legacy' WHERE EXISTS (SELECT FROM pg_tables WHERE tablename = 'legacy') \\gexec",
      "WITH t AS (SELECT 1) SELECT 'ALTER TABLE ' || tablename || ' DROP COLUMN note' FROM pg_tables \\gexec",
      "SELECT statement FROM pending_changes \\gexec",
      "WITH d AS (DELETE FROM jobs RETURNING id) SELECT 'DROP TABLE job_' || id FROM d \\gexec",
    ].join("\n");
    expect(summary(classify([migration("0002", sql)]))).toEqual([
      "drop-table breaking 0002: legacy",
      "drop-column breaking 0002: dynamic_part.note",
      "unreadable-sql needs-action 0002: dynamic SQL",
      "delete-data needs-action 0002: jobs",
      "drop-table breaking 0002: job_dynamic_part",
    ]);
  });

  it("reads DbUp's $schema$ qualifier in Postgres as a name, not as a dollar quote", () => {
    const sql = [
      "ALTER TABLE $schema$.users DROP COLUMN legacy;",
      "CREATE FUNCTION f() RETURNS int AS $schema$ SELECT 1; $schema$ LANGUAGE sql;",
      "DROP TABLE $schema$.sessions;",
    ].join("\n");
    expect(summary(classify([migration("0002", sql)]))).toEqual([
      "drop-column breaking 0002: $schema$.users.legacy",
      "drop-table breaking 0002: $schema$.sessions",
    ]);
  });

  it("gives no finding for T-SQL temp tables and table variables", () => {
    const sql = [
      "CREATE TABLE #s (Id int NOT NULL)",
      "INSERT INTO #s (Id) VALUES (1)",
      "UPDATE #s SET Id = 2",
      "TRUNCATE TABLE #s",
      "DROP TABLE #s",
      "DELETE FROM @ids",
      "DROP TABLE Orders",
    ].join("\n");
    expect(summary(classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" }))).toEqual([
      "drop-table breaking 0002: Orders",
    ]);
  });

  it("describes safe follow-ups on a new table without the original rule's risk text", () => {
    const items = classify([
      migration(
        "0002",
        [
          'CREATE TABLE "Flags" ("Id" int NOT NULL, "Key" text NOT NULL);',
          'CREATE UNIQUE INDEX "IX_Flags_Key" ON "Flags" ("Key");',
          'INSERT INTO "Flags" ("Id", "Key") VALUES (1, \'a\');',
          'INSERT INTO "Flags" ("Id", "Key") VALUES (2, \'b\');',
        ].join("\n"),
      ),
    ]);
    expect(summary(items)).toEqual([
      "create-table safe 0002: Flags",
      "add-unique-index safe 0002: Flags",
      "insert-explicit-id safe 0002: Flags",
    ]);
    expect(items[2]?.finding.message).toBe(
      "inserts rows with explicit ids into Flags; the table is created by these migrations, so no old build uses it",
    );
    for (const { finding } of items.slice(1)) {
      expect(finding.message).not.toMatch(/start failing|precondition/);
    }
  });

  it("keeps a drop and recreate of an existing table breaking", () => {
    const items = classify([
      migration(
        "0002",
        'DROP TABLE "Pets";\nCREATE TABLE "Pets" ("Id" int);\nCREATE UNIQUE INDEX i ON "Pets" ("Id");',
      ),
    ]);
    expect(summary(items)).toEqual([
      "drop-table breaking 0002: Pets",
      "create-table safe 0002: Pets",
      "add-unique-index needs-action 0002: Pets",
    ]);
  });

  it("does not treat CREATE TABLE IF NOT EXISTS of a base table as new", () => {
    const sql = 'CREATE TABLE IF NOT EXISTS "Pets" ("Id" int);\nCREATE UNIQUE INDEX i ON "Pets" ("Id");';
    expect(summary(classify([migration("0002", sql)], { baseTables: ["public.pets"] }))[1]).toBe(
      "add-unique-index needs-action 0002: Pets",
    );
    expect(summary(classify([migration("0002", sql)]))[1]).toBe("add-unique-index safe 0002: Pets");
  });

  it.each<[string, SqlDialect, string]>([
    [
      "a T-SQL IF",
      "sqlserver",
      "IF OBJECT_ID(N'dbo.Orders', N'U') IS NULL\n  CREATE TABLE dbo.Orders (Id int, Legacy int)\nGO\n",
    ],
    [
      "a Postgres DO block",
      "postgres",
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'orders') THEN CREATE TABLE dbo.orders (id int); END IF; END $$;\n",
    ],
  ])("does not treat a base table created again behind %s as new", (_name, dialect, create) => {
    const sql = `${create}ALTER TABLE dbo.Orders DROP COLUMN Legacy;`;
    const items = classify([migration("0002", sql, dialect)], { dialect, baseTables: ["dbo.orders"] });
    expect(summary(items)[1]).toBe("drop-column breaking 0002: dbo.Orders.Legacy");
  });

  it("follows a rename of a table created by the new migrations", () => {
    const items = classify([
      migration("0002", 'CREATE TABLE "a" ("id" int);'),
      migration("0003", 'ALTER TABLE "a" RENAME TO "b";\nCREATE UNIQUE INDEX i ON "b" ("id");'),
    ]);
    expect(summary(items)).toEqual([
      "create-table safe 0002: a",
      "rename-table safe 0003: a",
      "add-unique-index safe 0003: b",
    ]);
  });

  it("reports a dropped view that is created again as a redefinition", () => {
    const items = classify([
      migration("0002", "DROP VIEW v_pets;\nCREATE OR REPLACE VIEW v_pets AS SELECT 1;\nDROP VIEW v_old;"),
    ]);
    expect(summary(items)).toEqual([
      "object-redefined needs-action 0002: v_pets",
      "drop-object breaking 0002: v_old",
    ]);
  });

  it.each<[string, string, string[]]>([
    [
      "a materialized view for a view",
      "DROP VIEW v; CREATE MATERIALIZED VIEW v AS SELECT 1;",
      ["object-redefined needs-action 0002: v"],
    ],
    [
      "a view for a materialized view",
      "DROP MATERIALIZED VIEW v; CREATE VIEW v AS SELECT 1;",
      ["object-redefined needs-action 0002: v"],
    ],
    [
      "a materialized view that is renamed to the name",
      "CREATE MATERIALIZED VIEW n AS SELECT 1; ALTER VIEW v RENAME TO o; ALTER MATERIALIZED VIEW n RENAME TO v; DROP VIEW o;",
      ["object-redefined needs-action 0002: v"],
    ],
    [
      "a materialized view that is dropped for good",
      "DROP VIEW v; CREATE MATERIALIZED VIEW v AS SELECT 1; DROP MATERIALIZED VIEW v;",
      ["object-redefined needs-action 0002: v", "drop-object breaking 0002: v"],
    ],
    [
      "a materialized view that is renamed away",
      "DROP VIEW v; CREATE MATERIALIZED VIEW v AS SELECT 1; ALTER MATERIALIZED VIEW v RENAME TO w;",
      ["object-redefined needs-action 0002: v", "drop-object breaking 0002: v"],
    ],
    [
      "a table",
      "DROP VIEW v; CREATE TABLE v (a int);",
      ["drop-object breaking 0002: v", "create-table safe 0002: v"],
    ],
    [
      "a materialized view of another schema",
      "DROP VIEW v; CREATE MATERIALIZED VIEW s.v AS SELECT 1;",
      ["drop-object breaking 0002: v"],
    ],
  ])("judges a view that gives way to %s", (_, sql, expected) => {
    expect(summary(classify([migration("0002", sql)]))).toEqual(expected);
  });

  it("reads a type replaced through renames as a redefinition and ignores the name of the new one", () => {
    const sql = [
      "CREATE TYPE \"Status_new\" AS ENUM ('a');",
      'ALTER TYPE "Status" RENAME TO "Status_old";',
      'ALTER TYPE "Status_new" RENAME TO "Status";',
    ];
    expect(summary(classify([migration("0002", sql.join("\n"))]))).toEqual([
      "object-redefined needs-action 0002: Status",
    ]);
  });

  it("gives no finding for dropping the name that these migrations gave a type", () => {
    const sql = [
      "ALTER TYPE status RENAME TO status_old;",
      "CREATE TYPE status AS ENUM ('a');",
      "DROP TYPE status_old;",
    ];
    expect(summary(classify([migration("0002", sql.join("\n"))]))).toEqual([
      "object-redefined needs-action 0002: status",
    ]);
  });

  it.each([
    [
      "renamed onto the old name",
      "ALTER TYPE s RENAME TO s_old; CREATE TYPE s_new AS ENUM ('a'); ALTER TYPE s_new RENAME TO s; DROP TYPE s;",
      ["object-redefined needs-action 0002: s", "drop-object breaking 0002: s"],
    ],
    [
      "created again and renamed away",
      "DROP VIEW v; CREATE VIEW v AS SELECT 1; ALTER VIEW v RENAME TO w;",
      ["object-redefined needs-action 0002: v", "drop-object breaking 0002: v"],
    ],
  ])("reports an object that takes an old name and loses it: %s", (_, sql, expected) => {
    expect(summary(classify([migration("0002", sql)]))).toEqual(expected);
  });

  it.each<[string, SqlDialect, string]>([
    [
      "a helper function",
      "postgres",
      "CREATE FUNCTION slugify(t text, size int DEFAULT 5) RETURNS text AS $$ SELECT lower(t) $$ LANGUAGE sql;\nSELECT slugify('A');\nDROP FUNCTION slugify(text, integer);",
    ],
    ["a view", "postgres", "CREATE VIEW v AS SELECT 1;\nDROP VIEW v;\nCREATE VIEW v AS SELECT 2;"],
    ["a schema with its content", "postgres", "CREATE SCHEMA staging;\nDROP SCHEMA staging CASCADE;"],
    [
      "an enum under its next name",
      "postgres",
      "CREATE TYPE a AS ENUM ('x');\nALTER TYPE a RENAME TO b;\nALTER TYPE b RENAME VALUE 'x' TO 'y';\nALTER TYPE b ADD VALUE 'z';\nDROP TYPE b;",
    ],
    [
      "a function of the session's own schema",
      "postgres",
      "CREATE OR REPLACE FUNCTION pg_temp.f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;\nDROP FUNCTION pg_temp.f();",
    ],
    [
      "a helper procedure",
      "sqlserver",
      "CREATE PROCEDURE dbo.Fix AS SELECT 1\nGO\nEXEC dbo.Fix\nGO\nDROP PROC dbo.Fix\nGO",
    ],
    [
      "a temporary procedure",
      "sqlserver",
      "CREATE OR ALTER PROCEDURE #Fix AS SELECT 1\nGO\nDROP PROCEDURE #Fix\nGO",
    ],
    [
      "a view of an EXEC text",
      "sqlserver",
      "EXEC(N'CREATE VIEW dbo.V AS SELECT 1 AS A')\nGO\nDROP VIEW dbo.V",
    ],
  ])("gives no finding for changing and dropping %s that these migrations create", (_name, dialect, sql) => {
    const items = classify([migration("0002", sql, dialect)], { dialect });
    expect(summary(items).filter((line) => !line.startsWith("create-schema"))).toEqual([]);
  });

  it.each<[string, SqlDialect, string, string]>([
    [
      "an older overload of a new function",
      "postgres",
      "CREATE FUNCTION f(a int, b int) RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;\nDROP FUNCTION f(int);",
      "f",
    ],
    [
      "an older overload of a renamed function",
      "postgres",
      "ALTER FUNCTION g(int) RENAME TO f;\nDROP FUNCTION f(text);",
      "f",
    ],
    [
      "a view that another statement dropped before",
      "postgres",
      "DROP VIEW v;\nCREATE VIEW v AS SELECT 1;\nDROP VIEW v;",
      "v",
    ],
    [
      "a type that a DO block may have found",
      "postgres",
      "DO $$ BEGIN CREATE TYPE st AS ENUM ('a'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;\nDROP TYPE st;",
      "st",
    ],
    [
      "a type that a T-SQL IF may have found",
      "sqlserver",
      "IF TYPE_ID(N'dbo.IdList') IS NULL\n  CREATE TYPE dbo.IdList AS TABLE (Id int)\nGO\nDROP TYPE dbo.IdList",
      "dbo.IdList",
    ],
    [
      "a view that a one-line T-SQL IF may have found",
      "sqlserver",
      "IF @isNew = 1 EXEC(N'CREATE VIEW dbo.V AS SELECT 1 AS A')\nGO\nDROP VIEW dbo.V",
      "dbo.V",
    ],
  ])("keeps the drop of %s breaking", (_name, dialect, sql, object) => {
    const items = classify([migration("0002", sql, dialect)], { dialect });
    expect(summary(items).at(-1)).toBe(`drop-object breaking 0002: ${object}`);
  });

  it("makes the drop and the changes of a table that SELECT INTO created safe", () => {
    const sql = "SELECT * INTO dbo.Pets_Copy FROM dbo.Pets\nDROP TABLE dbo.Pets_Copy\nDROP TABLE dbo.Pets";
    expect(summary(classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" }))).toEqual([
      "create-table safe 0002: dbo.Pets_Copy",
      "drop-table safe 0002: dbo.Pets_Copy",
      "drop-table breaking 0002: dbo.Pets",
    ]);
  });

  it("keeps changes breaking after a new table took the name of an older one", () => {
    const sql = [
      "SELECT * INTO dbo.Tmp_Pets FROM dbo.Pets",
      "DROP TABLE dbo.Pets",
      "EXEC sp_rename 'dbo.Tmp_Pets', 'Pets'",
      "ALTER TABLE dbo.Pets DROP COLUMN Url",
    ].join("\n");
    expect(summary(classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" }))).toEqual([
      "create-table safe 0002: dbo.Tmp_Pets",
      "drop-table breaking 0002: dbo.Pets",
      "rename-table safe 0002: dbo.Tmp_Pets",
      "drop-column breaking 0002: dbo.Pets.Url",
    ]);
  });

  it.each(["SET NOCOUNT ON", "DECLARE @n int = 1, @m int", "PRINT 'copy'"])(
    "knows the table of a T-SQL SELECT INTO on the line after %s",
    (header) => {
      const sql = `${header}\nSELECT * INTO dbo.Copy FROM dbo.Orders\nDROP TABLE dbo.Copy`;
      const items = classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" });
      expect(summary(items)).toEqual(["create-table safe 0002: dbo.Copy", "drop-table safe 0002: dbo.Copy"]);
      expect(items[0]?.finding.evidence[0]?.line).toBe(2);
    },
  );

  it("does not read a variable that PL/pgSQL SELECT INTO fills as a table", () => {
    const sql = "DO $$ DECLARE n int; BEGIN SELECT count(*) INTO n FROM pets; DROP TABLE n; END $$;";
    expect(summary(classify([migration("0002", sql)]))).toEqual(["drop-table breaking 0002: n"]);
  });

  it("reads every branch of a PL/pgSQL CASE, but not the later handlers of an exception", () => {
    const sql = [
      "DO $$ BEGIN",
      "  CASE WHEN true THEN DROP TABLE a;",
      "  WHEN 1 > 2 THEN DROP TABLE b;",
      "  ELSE DROP TABLE c; END CASE;",
      "  CASE n WHEN 1 THEN NULL; WHEN 2 THEN DROP TABLE e; END CASE;",
      "EXCEPTION WHEN undefined_table THEN NULL;",
      "  WHEN others THEN DELETE FROM d;",
      "END $$;",
    ].join("\n");
    expect(summary(classify([migration("0002", sql)]))).toEqual([
      "drop-table breaking 0002: a",
      "drop-table breaking 0002: b",
      "drop-table breaking 0002: c",
      "drop-table breaking 0002: e",
    ]);
  });

  it("knows a new T-SQL table with a space in its name after a column rename", () => {
    const sql =
      "CREATE TABLE [Order Details] (Id int)\nEXEC sp_rename N'[Order Details].[Id]', N'Key', N'COLUMN'";
    expect(summary(classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" }))[1]).toBe(
      "rename-column safe 0002: Order Details.Id",
    );
  });

  it("gives no finding for moving a new view, or renaming its columns", () => {
    const sql =
      "CREATE VIEW v AS SELECT 1 AS a;\nALTER VIEW v RENAME COLUMN a TO b;\nALTER VIEW v SET SCHEMA app;\nDROP VIEW app.v;";
    expect(classify([migration("0002", sql)])).toEqual([]);
  });

  it("keeps a renamed value of an enum that takes an older enum's name breaking", () => {
    const sql = [
      "CREATE TYPE st_new AS ENUM ('a');",
      "ALTER TYPE st RENAME TO st_old;",
      "ALTER TYPE st_new RENAME TO st;",
      "ALTER TYPE st RENAME VALUE 'a' TO 'b';",
    ];
    expect(summary(classify([migration("0002", sql.join("\n"))])).at(-1)).toBe(
      "enum-value-renamed breaking 0002: st",
    );
  });

  it("counts the drop of an object created without a base migration as unproven", () => {
    const options = {
      sourceName: "app",
      dialect: "postgres" as const,
      migrations: [migration("0001", "CREATE VIEW v AS SELECT 1;"), migration("0002", "DROP VIEW v;")],
      baseTables: new Set<string>(),
      baseObjects: new ObjectList(),
      revision: REVISION,
    };
    expect(summary(findUnprovenSafe(classifyMigrations(options), options))).toEqual([
      "drop-object breaking 0002: v",
    ]);
  });

  it("does not read the permissions of a T-SQL GRANT as statements", () => {
    const sql =
      "GRANT SELECT,\n  INSERT,\n  UPDATE,\n  DELETE ON SCHEMA::dbo TO app\nDENY\n  DELETE ON dbo.t TO app\nDROP TABLE a";
    const items = classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" });
    expect(summary(items)).toEqual(["drop-table breaking 0002: a"]);
  });

  it("reports the rename of a view that CREATE OR REPLACE may have found", () => {
    const sql = "CREATE OR REPLACE VIEW v AS SELECT 1;\nALTER VIEW v RENAME TO w;";
    expect(summary(classify([migration("0002", sql)]))).toEqual(["drop-object breaking 0002: v"]);
  });

  it("gives no finding for a temp table named with its database", () => {
    const sql = "DROP TABLE IF EXISTS tempdb..#x";
    expect(classify([migration("0002", sql, "sqlserver")], { dialect: "sqlserver" })).toEqual([]);
  });

  it("reports every view of a DROP list that is not created again", () => {
    const items = classify([migration("0002", "DROP VIEW a, b;\nCREATE VIEW a AS SELECT 1;")]);
    expect(summary(items)).toEqual(["object-redefined needs-action 0002: a", "drop-object breaking 0002: b"]);
  });

  it("merges single-row explicit-id inserts into one finding per migration and table", () => {
    const sql = [1, 2, 3]
      .map((id) => `INSERT INTO "Breeds" ("Id", "Name") VALUES (${id}, 'b${id}');`)
      .join("\n");
    const items = classify([
      migration("0002", sql),
      migration("0003", 'INSERT INTO "Breeds" ("Id") VALUES (9);'),
    ]);
    expect(summary(items)).toEqual([
      "insert-explicit-id needs-action 0002: Breeds",
      "insert-explicit-id needs-action 0003: Breeds",
    ]);
    expect(items[0]?.finding.message).toContain("inserts 3 row(s) into Breeds with explicit Id 1-3");
    expect(items[0]?.finding.evidence[0]?.line).toBe(1);
  });

  describe("sequence reset after explicit-id inserts", () => {
    const INSERTS = [
      'INSERT INTO s."T" ("Id", "Name") VALUES (418, \'a\');',
      'INSERT INTO s."T" ("Id", "Name") VALUES (496, \'b\');',
    ].join("\n");
    const EF_SETVAL = [
      "DO $EF$",
      "BEGIN",
      '    IF NOT EXISTS(SELECT 1 FROM "__EFMigrationsHistory" WHERE "MigrationId" = \'0002\') THEN',
      "    PERFORM setval(",
      "        pg_get_serial_sequence('s.\"T\"', 'Id'),",
      "        GREATEST(",
      '            (SELECT MAX("Id") FROM s."T") + 1,',
      "            nextval(pg_get_serial_sequence('s.\"T\"', 'Id'))),",
      "        false);",
      "    END IF;",
      "END $EF$;",
    ].join("\n");

    it("keeps only the max(Id) precondition when an EF setval follows the inserts", () => {
      const items = classify([migration("0002", `${INSERTS}\n${EF_SETVAL}`)]);
      expect(summary(items)).toEqual(["insert-explicit-id needs-action 0002: s.T"]);
      expect(items[0]?.finding.message).toBe(
        "inserts 2 row(s) into s.T with explicit Id 418-496; precondition: production max(Id) < 418; the migration moves the identity sequence past them",
      );
      expect(items[0]?.finding.evidence).toEqual([
        { ...REVISION, path: "db/0002.sql", line: 1 },
        { ...REVISION, path: "db/0002.sql", line: 6 },
      ]);
    });

    it("keeps today's message without a setval", () => {
      const items = classify([migration("0002", INSERTS)]);
      expect(items[0]?.finding.message).toBe(
        "inserts 2 row(s) into s.T with explicit Id 418-496; precondition: production max(Id) < 418, and the identity sequence must continue after 496",
      );
      expect(items[0]?.finding.evidence).toHaveLength(1);
    });

    it("ignores a setval on another table or before the inserts", () => {
      const other = EF_SETVAL.replaceAll('s."T"', 's."U"');
      for (const sql of [`${INSERTS}\n${other}`, `${EF_SETVAL}\n${INSERTS}`]) {
        const items = classify([migration("0002", sql)]);
        expect(items[0]?.finding.message).toContain("the identity sequence must continue after 496");
        expect(items[0]?.finding.evidence).toHaveLength(1);
      }
    });

    it("accepts a literal restart above the last id and rejects one that is not", () => {
      const message = (reset: string) =>
        classify([migration("0002", `${INSERTS}\n${reset}`)])[0]?.finding.message ?? "";
      expect(message('ALTER SEQUENCE s."T_Id_seq" RESTART WITH 497;')).toContain(
        "moves the identity sequence",
      );
      expect(message('ALTER TABLE s."T" ALTER COLUMN "Id" RESTART WITH 497;')).toContain(
        "moves the identity sequence",
      );
      expect(message("SELECT setval('s.\"T_Id_seq\"', 496);")).toContain("moves the identity sequence");
      expect(message("SELECT setval('s.\"T_Id_seq\"', 496, false);")).toContain(
        "the identity sequence must continue after 496",
      );
      expect(message('ALTER SEQUENCE s."T_Id_seq" RESTART;')).toContain(
        "the identity sequence must continue after 496",
      );
    });
  });

  it("applies IDENTITY_INSERT only within the same migration", () => {
    const identity = migration(
      "A",
      "IF EXISTS (SELECT * FROM [sys].[identity_columns] WHERE [object_id] = OBJECT_ID(N'[Breeds]'))\n    SET IDENTITY_INSERT [Breeds] ON;\nINSERT INTO [Breeds] ([No]) VALUES (1);",
      "sqlserver",
    );
    const later = migration("B", "INSERT INTO [Breeds] ([No]) VALUES (2);", "sqlserver");
    expect(summary(classify([identity, later], { dialect: "sqlserver" }))).toEqual([
      "insert-explicit-id needs-action A: Breeds",
    ]);
  });

  describe("routines that the migrations define and use", () => {
    const HELPER =
      "CREATE FUNCTION app.migrate(a int) RETURNS void AS $$ BEGIN ALTER TABLE users DROP COLUMN x; END $$ LANGUAGE plpgsql;\n";
    const check = (sql: string, dialect: SqlDialect = "postgres") =>
      classify([migration("A", sql, dialect)], { dialect });
    const REPORTED = "unreadable-sql needs-action A: app.migrate";

    it.each([
      ["run", "SELECT app.migrate(1);\nDROP FUNCTION app.migrate(int);"],
      ["run in a DO block", "DO $x$ BEGIN\nPERFORM app.migrate(1); END $x$;"],
      ["dropped", "DROP FUNCTION app.migrate;"],
    ])("reports one with a statement to check that is %s", (_, use) => {
      expect(summary(check(HELPER + use))).toEqual([REPORTED]);
    });

    it("points at the first use and names the first statement to check", () => {
      const [item] = check(`${HELPER}SELECT app.migrate(1);\nSELECT app.migrate(2);`);
      expect(item?.finding.message).toBe(
        "runs function app.migrate, which these migrations define; its body is not classified: check by hand what it does (the first statement to check is drop-column on users.x)",
      );
      expect(item?.finding.evidence).toEqual([{ ...REVISION, path: "db/A.sql", line: 2 }]);
    });

    it.each([
      ["SQL", "LANGUAGE sql AS 'ALTER TABLE users DROP COLUMN x'"],
      ["PL/pgSQL", "AS 'BEGIN UPDATE users SET a = ''b''; END' LANGUAGE plpgsql"],
    ])("reads a %s body that is a plain string", (_, body) => {
      const sql = `CREATE FUNCTION f() RETURNS void ${body};\nSELECT f();\nDROP FUNCTION f();`;
      expect(summary(check(sql))).toEqual(["unreadable-sql needs-action A: f"]);
    });

    it("does not read the library and symbol of a C function as a body", () => {
      const sql = "CREATE FUNCTION f() RETURNS int AS 'DELETE FROM t', 'f' LANGUAGE c;\nSELECT f();";
      expect(summary(check(sql))).toEqual([]);
    });

    it("reports a T-SQL temporary procedure", () => {
      const sql =
        "CREATE PROCEDURE #Fix @a AS int AS\nBEGIN\n  SET NOCOUNT ON\n  UPDATE dbo.Users SET A = @a\nEND\nGO\nEXEC #Fix 1\nGO\nDROP PROCEDURE #Fix";
      expect(summary(check(sql, "sqlserver"))).toEqual(["unreadable-sql needs-action A: #Fix"]);
    });

    it.each([
      ["only defined", HELPER],
      ["used by a trigger", `${HELPER}CREATE TRIGGER t BEFORE INSERT ON a EXECUTE FUNCTION app.migrate();`],
      ["defined again after its drop", `${HELPER}DROP FUNCTION app.migrate(int);\n${HELPER}`],
      [
        "without a statement to check",
        "CREATE FUNCTION app.migrate() RETURNS void AS $$ BEGIN EXECUTE format('CREATE TABLE %I (id int)', 'p'); END $$ LANGUAGE plpgsql;\nSELECT app.migrate();",
      ],
    ])("gives no finding for one that is %s", (_, sql) => {
      expect(summary(check(sql))).toEqual([]);
    });

    it("gives no finding when the body changes only what the migrations created", () => {
      const sql =
        "CREATE TABLE n (id int);\nCREATE FUNCTION fill() RETURNS void AS $$ UPDATE n SET id = 1 $$ LANGUAGE sql;\nSELECT fill();";
      expect(summary(check(sql))).toEqual(["create-table safe A: n"]);
    });

    it("tells overloads of a dropped function apart", () => {
      expect(summary(check(`${HELPER}DROP FUNCTION app.migrate(text);`))).toEqual([
        "drop-object breaking A: app.migrate",
      ]);
    });
  });

  it("reports nested EXEC statements at the line of the EXEC", () => {
    const items = classify(
      [
        migration(
          "A",
          "SELECT 1;\nIF SCHEMA_ID(N'system') IS NULL EXEC(N'CREATE SCHEMA [system];\nDROP TABLE [x];');",
          "sqlserver",
        ),
      ],
      { dialect: "sqlserver" },
    );
    expect(items.map(({ finding }) => [finding.id, finding.evidence[0]?.line])).toEqual([
      ["create-schema", 2],
      ["drop-table", 2],
    ]);
  });

  it("matches statements inside a drizzle DO block at their own line", () => {
    const sql = [
      'CREATE TABLE "a" ("id" serial);',
      "--> statement-breakpoint",
      "DO $$ BEGIN",
      ' ALTER TABLE "b" ADD CONSTRAINT "fk" FOREIGN KEY ("a_id") REFERENCES "a"("id");',
      "EXCEPTION",
      " WHEN duplicate_object THEN null;",
      "END $$;",
    ].join("\n");
    const items = classify([migration("0002", sql)]);
    expect(items.map(({ finding }) => [finding.id, finding.class, finding.evidence[0]?.line])).toEqual([
      ["create-table", "safe", 1],
      ["add-constraint", "needs-action", 4],
    ]);
  });

  it("reads EF Npgsql EnsureSchema inside a guard body", () => {
    const body =
      "IF NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname = 'system') THEN\n    CREATE SCHEMA system;\nEND IF;";
    expect(summary(classify([migration("Init", body)]))).toEqual(["create-schema safe Init: system"]);
  });
});

describe("classifyMigrations wrappers and order (impl review)", () => {
  it.each([
    [
      "RAISE EXCEPTION before the statement",
      "DO $$ BEGIN IF EXISTS (SELECT 1 FROM x) THEN RAISE EXCEPTION 'no'; END IF; DROP TABLE \"Pets\"; END $$;",
    ],
    ["LANGUAGE after the body", 'DO $$ BEGIN DROP TABLE "Pets"; END $$ LANGUAGE plpgsql;'],
    ["an ELSE branch", 'DO $$ BEGIN IF x THEN SELECT 1; ELSE DROP TABLE "Pets"; END IF; END $$;'],
  ])("finds a DROP TABLE in a DO block with %s", (_name, sql) => {
    expect(summary(classify([migration("0002", sql)]))).toEqual(["drop-table breaking 0002: Pets"]);
  });

  it("unwraps an EXEC literal that starts with SET IDENTITY_INSERT", () => {
    const sql = "EXEC(N'SET IDENTITY_INSERT [T] ON; INSERT INTO [T] ([Id]) VALUES (1); DROP TABLE [X]');";
    expect(summary(classify([migration("A", sql, "sqlserver")], { dialect: "sqlserver" }))).toEqual([
      "insert-explicit-id needs-action A: T",
      "drop-table breaking A: X",
    ]);
  });

  it("keeps a view that is created and then dropped a breaking drop", () => {
    const items = classify([
      migration("0002", "CREATE OR REPLACE VIEW v AS SELECT 1;"),
      migration("0003", "DROP VIEW v;"),
    ]);
    expect(summary(items)).toEqual(["drop-object breaking 0003: v"]);
  });

  it("stops treating inserts as explicit ids after IDENTITY_INSERT OFF", () => {
    const sql = [
      "SET IDENTITY_INSERT [T] ON;",
      "INSERT INTO [T] ([Id], [N]) VALUES (418, 'a');",
      "SET IDENTITY_INSERT [T] OFF;",
      "INSERT INTO [T] ([N]) VALUES ('b');",
    ].join("\n");
    const items = classify([migration("A", sql, "sqlserver")], { dialect: "sqlserver" });
    expect(items.map(({ finding }) => finding.message)).toEqual([expect.stringContaining("max(Id) < 418")]);
  });

  it("merges 150,000 single-row inserts", () => {
    const sql = Array.from(
      { length: 150_000 },
      (_, index) => `INSERT INTO "B" ("Id") VALUES (${index + 1});`,
    ).join("\n");
    // Merging that copies the earlier inserts every time runs past the test timeout at this size.
    const items = classify([migration("0002", sql)]);
    expect(items.map(({ finding }) => finding.message)).toEqual([
      expect.stringContaining("150000 row(s) into B with explicit Id 1-150000"),
    ]);
  });

  it("reads one insert with 200,000 tuples without overflowing the stack", () => {
    const values = Array.from({ length: 200_000 }, (_, index) => `(${index + 1})`).join(", ");
    const items = classify([migration("0002", `INSERT INTO "B" ("Id") VALUES ${values};`)]);
    expect(items[0]?.finding.message).toContain("200000 row(s) into B with explicit Id 1-200000");
  });
});

describe("classifyMigrations columns added by the new migrations", () => {
  const changesOf = (sql: string[], dialect: SqlDialect = "postgres", baseTables: string[] = []) =>
    summary(
      classify(
        sql.map((text, index) => migration(`000${index + 2}`, text, dialect)),
        { dialect, baseTables },
      ),
    );

  it("reports a NOT NULL column whose default a later migration drops as required", () => {
    const items = classify([
      migration("0002", "ALTER TABLE users ADD COLUMN status text NOT NULL DEFAULT 'active';"),
      migration("0003", "\nALTER TABLE users ALTER COLUMN status DROP DEFAULT;"),
    ]);
    expect(summary(items)).toEqual([
      "add-required-column breaking 0002: users.status",
      "drop-default needs-action 0003: users.status",
    ]);
    expect(items[0]?.finding.message).toBe(
      "adds users.status as NOT NULL and drops its default later: inserts by old builds do not set it and fail",
    );
    expect(items[0]?.finding.evidence).toEqual([
      { ...REVISION, path: "db/0002.sql", line: 1 },
      { ...REVISION, path: "db/0003.sql", line: 2 },
    ]);
  });

  it.each([
    ["DROP CONSTRAINT", "ALTER TABLE dbo.Users DROP CONSTRAINT DF_tmp"],
    ["DROP without CONSTRAINT", "ALTER TABLE dbo.Users DROP DF_tmp"],
    ["a DROP list", "ALTER TABLE [dbo].[Users] DROP CONSTRAINT [CK_x], [df_tmp], COLUMN [Old]"],
  ])("reads the named T-SQL default dropped by %s", (_name, drop) => {
    const add = "ALTER TABLE dbo.Users ADD Status int NOT NULL CONSTRAINT DF_tmp DEFAULT (0)";
    expect(changesOf([`${add}\nGO\n${drop}\nGO`], "sqlserver")[0]).toBe(
      "add-required-column breaking 0002: dbo.Users.Status",
    );
  });

  it("follows a renamed column to the drop of its default", () => {
    const sql = [
      "ALTER TABLE users ADD COLUMN state text NOT NULL DEFAULT 'a';",
      "ALTER TABLE users RENAME COLUMN state TO status;",
      "ALTER TABLE users ALTER COLUMN status DROP DEFAULT;",
    ];
    expect(changesOf(sql)[0]).toBe("add-required-column breaking 0002: users.state");
  });

  it.each<[string, SqlDialect, string]>([
    ["is set again", "postgres", "ALTER TABLE t ALTER c DROP DEFAULT; ALTER TABLE t ALTER c SET DEFAULT 1;"],
    ["is dropped with NOT NULL", "postgres", "ALTER TABLE t ALTER c DROP DEFAULT, ALTER c DROP NOT NULL;"],
    ["is dropped with the column", "postgres", "ALTER TABLE t ALTER c DROP DEFAULT; ALTER TABLE t DROP c;"],
    [
      "is replaced",
      "sqlserver",
      "ALTER TABLE t DROP CONSTRAINT d; ALTER TABLE t ADD CONSTRAINT e DEFAULT 1 FOR c;",
    ],
    [
      "is dropped for a nullable column",
      "sqlserver",
      "ALTER TABLE t DROP CONSTRAINT d; ALTER TABLE t ALTER COLUMN c int NULL;",
    ],
    ["stays and another constraint goes", "sqlserver", "ALTER TABLE t DROP CONSTRAINT other;"],
  ])("keeps the added column safe when its default %s", (_name, dialect, later) => {
    const add = "ALTER TABLE t ADD c int NOT NULL CONSTRAINT d DEFAULT 0;";
    expect(changesOf([add, later], dialect)[0]).toBe("add-column safe 0002: t.c");
  });

  it("makes later changes of an added column safe, through renames of the column and its table", () => {
    const items = classify([
      migration("0002", 'ALTER TABLE "users" ADD COLUMN "nick" text;'),
      migration("0003", 'ALTER TABLE "users" RENAME COLUMN "nick" TO "alias";'),
      migration("0004", 'ALTER TABLE "users" ALTER COLUMN "alias" SET DATA TYPE varchar(40);'),
      migration("0005", "ALTER TABLE users RENAME TO people;\nALTER TABLE people DROP COLUMN alias;"),
    ]);
    expect(summary(items)).toEqual([
      "add-column safe 0002: users.nick",
      "rename-column safe 0003: users.nick",
      "change-column-type safe 0004: users.alias",
      "rename-table breaking 0005: users",
      "drop-column safe 0005: people.alias",
    ]);
    expect(items[1]?.finding.message).toBe(
      "renames column users.nick; the column is added by these migrations, so no old build uses it",
    );
  });

  it("makes a T-SQL type change of an added column safe unless it adds NOT NULL", () => {
    const sql = [
      "ALTER TABLE t ADD a int NULL, b int NOT NULL DEFAULT 0",
      "ALTER TABLE t ALTER COLUMN a bigint NULL",
      "ALTER TABLE t ALTER COLUMN b bigint NOT NULL",
      "ALTER TABLE t ALTER COLUMN a bigint NOT NULL",
      "EXEC sp_rename 't.a', 'c', 'COLUMN'",
    ].join("\n");
    expect(changesOf([sql], "sqlserver").slice(2)).toEqual([
      "alter-column safe 0002: t.a",
      "alter-column safe 0002: t.b",
      "alter-column breaking 0002: t.a",
      "rename-column safe 0002: t.a",
    ]);
  });

  it("keeps SET NOT NULL on an added column breaking", () => {
    const sql = "ALTER TABLE t ADD c int; ALTER TABLE t ALTER c SET NOT NULL;";
    expect(changesOf([sql])[1]).toBe("set-not-null breaking 0002: t.c");
  });

  it.each<[string, SqlDialect, string]>([
    ["IF NOT EXISTS", "postgres", "ALTER TABLE t ADD COLUMN IF NOT EXISTS c int;"],
    [
      "a DO block",
      "postgres",
      "DO $$ BEGIN ALTER TABLE t ADD c int; EXCEPTION WHEN duplicate_column THEN NULL; END $$;",
    ],
    ["COL_LENGTH", "sqlserver", "IF COL_LENGTH('t', 'c') IS NULL\nBEGIN\n  ALTER TABLE t ADD c int;\nEND;"],
    [
      "a variable",
      "sqlserver",
      "DECLARE @n int = (SELECT COUNT(*) FROM sys.columns WHERE name = 'c')\nIF @n = 0\n  ALTER TABLE t ADD c int;",
    ],
  ])("keeps the class of later changes when %s says the column may exist", (_name, dialect, add) => {
    const found = changesOf([`${add}\nALTER TABLE t DROP COLUMN c;`], dialect);
    expect(found).toEqual(["add-column safe 0002: t.c", "drop-column breaking 0002: t.c"]);
  });

  it("keeps the class of later changes when an older column had the name", () => {
    const sql = [
      "ALTER TABLE t ADD total_new int;",
      "ALTER TABLE t DROP COLUMN total;",
      "ALTER TABLE t RENAME COLUMN total_new TO total;",
      "ALTER TABLE t ALTER COLUMN total TYPE bigint;",
      "ALTER TABLE t DROP COLUMN old;",
      "ALTER TABLE t ADD old int;",
      "ALTER TABLE t DROP COLUMN old;",
    ];
    expect(changesOf([sql.join("\n")])).toEqual([
      "add-column safe 0002: t.total_new",
      "drop-column breaking 0002: t.total",
      "rename-column safe 0002: t.total_new",
      "change-column-type breaking 0002: t.total",
      "drop-column breaking 0002: t.old",
      "add-column safe 0002: t.old",
      "drop-column breaking 0002: t.old",
    ]);
  });

  /** What EF Core writes before every T-SQL change of a column: it drops the default, whatever its name is. */
  const efDefaultDrop = (table: string, column: string, variable = "@var0") => `DECLARE ${variable} sysname;
SELECT ${variable} = [d].[name]
FROM [sys].[default_constraints] [d]
INNER JOIN [sys].[columns] [c] ON [d].[parent_column_id] = [c].[column_id] AND [d].[parent_object_id] = [c].[object_id]
WHERE ([d].[parent_object_id] = OBJECT_ID(N'[${table}]') AND [c].[name] = N'${column}');
IF ${variable} IS NOT NULL EXEC(N'ALTER TABLE [${table}] DROP CONSTRAINT [' + ${variable} + '];');`;
  const EF_ADD = "ALTER TABLE [Orders] ADD [Code] nvarchar(max) NOT NULL DEFAULT N'';";

  it("reports a required column whose default EF Core drops to alter the column", () => {
    const items = classify(
      [
        migration("0002", EF_ADD, "sqlserver"),
        migration(
          "0003",
          `${efDefaultDrop("Orders", "Code")}\nALTER TABLE [Orders] ALTER COLUMN [Code] nvarchar(20) NOT NULL;`,
          "sqlserver",
        ),
      ],
      { dialect: "sqlserver" },
    );
    expect(summary(items)).toEqual([
      "add-required-column breaking 0002: Orders.Code",
      "alter-column safe 0003: Orders.Code",
    ]);
    expect(items[0]?.finding.evidence).toEqual([
      { ...REVISION, path: "db/0002.sql", line: 1 },
      { ...REVISION, path: "db/0003.sql", line: 6 },
    ]);
  });

  it.each<[string, string, string[]]>([
    [
      "of another column",
      `${efDefaultDrop("Orders", "Status")}\nALTER TABLE [Orders] ALTER COLUMN [Status] int NULL;\nEXEC sp_rename N'[Orders].[Code]', N'Number', N'COLUMN';`,
      ["alter-column breaking 0003: Orders.Status", "rename-column safe 0003: Orders.Code"],
    ],
    [
      "of a column of another table",
      `${efDefaultDrop("Pets", "Code")}\nEXEC sp_rename N'[Orders].[Code]', N'Number', N'COLUMN';`,
      ["rename-column safe 0003: Orders.Code"],
    ],
    [
      "that gets another one",
      `${efDefaultDrop("Orders", "Code")}\nALTER TABLE [Orders] ALTER COLUMN [Code] nvarchar(20) NOT NULL;\nALTER TABLE [Orders] ADD DEFAULT N'x' FOR [Code];`,
      ["alter-column safe 0003: Orders.Code"],
    ],
    [
      "of a column that becomes nullable",
      `${efDefaultDrop("Orders", "Code")}\nALTER TABLE [Orders] ALTER COLUMN [Code] nvarchar(20) NULL;`,
      ["alter-column safe 0003: Orders.Code"],
    ],
    [
      "of a column that is dropped",
      `${efDefaultDrop("Orders", "Code")}\nALTER TABLE [Orders] DROP COLUMN [Code];`,
      ["drop-column safe 0003: Orders.Code"],
    ],
    [
      "next to a named constraint",
      "ALTER TABLE [Orders] DROP CONSTRAINT [FK_Orders_Shops_ShopId];\nEXEC sp_rename N'[Orders].[Code]', N'Number', N'COLUMN';",
      ["rename-column safe 0003: Orders.Code"],
    ],
  ])("keeps an added T-SQL column safe when EF Core drops the default %s", (_name, later, expected) => {
    expect(changesOf([EF_ADD, later], "sqlserver")).toEqual([
      "add-column safe 0002: Orders.Code",
      ...expected,
    ]);
  });

  it("follows each variable to the column it was looked up for", () => {
    const sql = [
      efDefaultDrop("Orders", "Code", "@code").replace(/\nIF.*$/, ""),
      efDefaultDrop("Orders", "Status", "@status").replace(/\nIF.*$/, ""),
      "EXEC(N'ALTER TABLE [Orders] DROP CONSTRAINT [' + @code + ']');",
    ].join("\n");
    expect(changesOf([EF_ADD, sql], "sqlserver")).toEqual(["add-required-column breaking 0002: Orders.Code"]);
  });

  it.each<[string, string]>([
    [
      "a constraint looked up by its table",
      "DECLARE @n sysname\nSELECT @n = d.name FROM sys.default_constraints d JOIN sys.tables t ON t.object_id = d.parent_object_id WHERE t.name = 'Orders'\nEXEC('ALTER TABLE dbo.Orders DROP CONSTRAINT ' + @n)",
    ],
    ["a constraint of a table in a variable", "EXEC('ALTER TABLE ' + @table + ' DROP CONSTRAINT ' + @name)"],
    [
      "a constraint with a name that SQL Server gave",
      "ALTER TABLE Orders DROP CONSTRAINT DF__Orders__Code__3B75D760",
    ],
    [
      "a statement declared with a looked-up name",
      "DECLARE @n sysname = (SELECT d.name FROM sys.default_constraints d JOIN sys.columns c ON c.default_object_id = d.object_id WHERE c.name = 'Code')\nDECLARE @sql nvarchar(max) = N'ALTER TABLE Orders DROP CONSTRAINT ' + @n\nEXEC(@sql)",
    ],
    [
      "a statement built in a variable",
      "DECLARE @sql nvarchar(max) = N'ALTER TABLE Orders DROP CONSTRAINT ' + @name\nEXEC sp_executesql @sql",
    ],
  ])("keeps the class of later changes after the drop of %s", (_name, drop) => {
    const later = [
      "ALTER TABLE Orders ALTER COLUMN Code nvarchar(20) NOT NULL",
      "EXEC sp_rename 'Orders.Code', 'Number', 'COLUMN'",
      "ALTER TABLE Orders DROP COLUMN Number",
    ].join("\n");
    expect(changesOf([EF_ADD, drop, later], "sqlserver").slice(-3)).toEqual([
      "alter-column breaking 0004: Orders.Code",
      "rename-column breaking 0004: Orders.Code",
      "drop-column safe 0004: Orders.Number",
    ]);
  });

  it.each([
    ["a default of NULL", "ALTER TABLE t ALTER c SET DEFAULT NULL;"],
    ["a dropped expression", "ALTER TABLE t ALTER COLUMN c DROP EXPRESSION;"],
  ])("reports an added Postgres column that ends required with %s", (_name, later) => {
    expect(changesOf(["ALTER TABLE t ADD c int NOT NULL DEFAULT 0;", later])[0]).toBe(
      "add-required-column breaking 0002: t.c",
    );
  });

  it("keeps the class of later changes when a Postgres loop drops defaults", () => {
    const loop =
      "DO $$ BEGIN EXECUTE format('ALTER TABLE t ALTER COLUMN %I DROP DEFAULT', name); END $$;\nALTER TABLE t RENAME c TO d;";
    expect(changesOf(["ALTER TABLE t ADD c int NOT NULL DEFAULT 0;", loop]).at(-1)).toBe(
      "rename-column breaking 0003: t.c",
    );
  });

  it("forgets the added columns of a table when another table takes its name", () => {
    const sql =
      "ALTER TABLE a ADD c int;\nDROP TABLE a;\nALTER TABLE b RENAME TO a;\nALTER TABLE a DROP COLUMN c;";
    expect(changesOf([sql]).at(-1)).toBe("drop-column breaking 0002: a.c");
  });

  it("follows an added column to another schema", () => {
    const sql = "ALTER TABLE a ADD c int;\nALTER TABLE a SET SCHEMA app;\nALTER TABLE app.a DROP COLUMN c;";
    expect(changesOf([sql]).at(-1)).toBe("drop-column safe 0002: app.a.c");
  });

  it("does not report a dropped default on a table the new migrations create", () => {
    const sql =
      "CREATE TABLE t (id int); ALTER TABLE t ADD c int NOT NULL DEFAULT 0; ALTER TABLE t ALTER c DROP DEFAULT;";
    expect(changesOf([sql])).toEqual([
      "create-table safe 0002: t",
      "add-column safe 0002: t.c",
      "drop-default safe 0002: t.c",
    ]);
  });
});

describe("classifyMigrations names that say too little", () => {
  const run = (sql: string, dialect: SqlDialect, base = "") =>
    summary(
      classify([migration("0002", sql, dialect)], {
        dialect,
        baseObjects: getCreatedObjects([migration("0001", base, dialect)], dialect),
      }),
    );

  it("does not take a dropped table for the new one when both names come from variables", () => {
    const sql =
      "EXEC(N'CREATE TABLE [Log_' + @next + N'] (Id int)')\nEXEC(N'DROP TABLE [Log_' + @old + N']')\nEXEC(N'CREATE VIEW [' + @a + N'] AS SELECT 1 AS A')\nEXEC(N'DROP VIEW [' + @b + N']')";
    expect(run(sql, "sqlserver")).toEqual([
      "create-table safe 0002: Log_dynamic_part",
      "drop-table breaking 0002: Log_dynamic_part",
      "drop-object breaking 0002: dynamic_part",
    ]);
  });

  it("still knows a new table in a schema that comes from a variable", () => {
    const sql =
      "EXEC(N'CREATE TABLE [' + @schema + N'].[Flags] (Id int)')\nEXEC(N'ALTER TABLE [' + @schema + N'].[Flags] ADD Name int NOT NULL')";
    expect(run(sql, "sqlserver")).toEqual([
      "create-table safe 0002: dynamic_part.Flags",
      "add-required-column safe 0002: dynamic_part.Flags.Name",
    ]);
  });

  it("keeps the drop of a view breaking when the base has it and a CASCADE dropped it unseen", () => {
    const sql =
      "DROP VIEW v CASCADE;\nCREATE VIEW v AS SELECT 1;\nCREATE VIEW w AS SELECT * FROM v;\nDROP VIEW w;";
    const base = "CREATE VIEW v AS SELECT 2;\nCREATE VIEW w AS SELECT * FROM v;";
    expect(run(sql, "postgres", base)).toEqual([
      "object-redefined needs-action 0002: v",
      "drop-object breaking 0002: w",
    ]);
  });

  it.each([
    [
      "was dropped at the base",
      "CREATE VIEW w AS SELECT 1;\nDROP VIEW w;",
      "CREATE VIEW w AS SELECT 1;\nDROP VIEW w;",
    ],
    [
      "is an overload the base does not have",
      "CREATE FUNCTION f(int) RETURNS int LANGUAGE sql AS 'select 1';",
      "CREATE FUNCTION f(int, int) RETURNS int LANGUAGE sql AS 'select 1';\nDROP FUNCTION f(int, int);",
    ],
  ])("gives no finding for a new object whose name %s", (_name, base, sql) => {
    expect(run(sql, "postgres", base)).toEqual([]);
  });

  it("does not take an older table for the new one whose former name it gets", () => {
    const sql = [
      "CREATE TABLE swap (id int);",
      "ALTER TABLE swap RENAME TO fresh;",
      "ALTER TABLE orders RENAME TO swap;",
      "ALTER TABLE swap DROP COLUMN total;",
      "ALTER TABLE fresh ADD note text NOT NULL;",
    ].join("\n");
    expect(run(sql, "postgres").slice(-2)).toEqual([
      "drop-column breaking 0002: swap.total",
      "add-required-column safe 0002: fresh.note",
    ]);
  });

  it("follows a new table to its next schema", () => {
    const sql =
      "CREATE TABLE staging.t (id int);\nALTER TABLE staging.t SET SCHEMA app;\nALTER TABLE app.t DROP id;";
    expect(run(sql, "postgres").at(-1)).toBe("drop-column safe 0002: app.t.id");
  });

  it("does not count a sequence as moved when a later statement moves it back", () => {
    const sql =
      "INSERT INTO t (id) VALUES (5);\nSELECT setval('t_id_seq', 9);\nALTER SEQUENCE t_id_seq RESTART WITH 2;";
    const [item] = classify([migration("0002", sql)]);
    expect(item?.explicitIds?.isSequenceMoved).toBe(false);
  });
});

describe("applyAccept", () => {
  const items = classify([
    migration("0002", 'ALTER TABLE "Pets" DROP COLUMN "A";\nALTER TABLE "Pets" DROP COLUMN "B";'),
  ]);

  it("accepts by rule and migration, keeping the class", () => {
    const { findings, usage } = applyAccept(items, [
      { id: "drop-column", migration: "0002", reason: "unused since 2.1" },
    ]);
    expect(findings.map((finding) => [finding.class, finding.accepted?.reason])).toEqual([
      ["breaking", "unused since 2.1"],
      ["breaking", "unused since 2.1"],
    ]);
    expect(usage[0]?.count).toBe(2);
  });

  it("narrows by object, case-insensitively, and reports unused entries", () => {
    const { findings, usage } = applyAccept(items, [
      { id: "drop-column", migration: "0002", object: "pets.a", reason: "r" },
      { id: "drop-column", migration: "0003", reason: "wrong migration" },
    ]);
    expect(findings.map((finding) => finding.accepted !== undefined)).toEqual([true, false]);
    expect(usage.map(({ count }) => count)).toEqual([1, 0]);
  });
});

describe("getCreatedTables", () => {
  it("leaves out tables that a later migration drops and follows renames", () => {
    const tables = getCreatedTables(
      [
        migration("0001", "CREATE TABLE a (id int); CREATE TABLE b (id int); CREATE TABLE c (id int);"),
        migration("0002", "DROP TABLE a; ALTER TABLE b RENAME TO d;"),
      ],
      "postgres",
    );
    expect([...tables].sort()).toEqual(["public.c", "public.d"]);
  });
});

describe("getBaseExplicitIds", () => {
  it("keeps the highest integer id per table with its line, unread ids and the first sequence reset", () => {
    const tables = getBaseExplicitIds(
      [
        migration(
          "0001",
          [
            'INSERT INTO dictionaries."PetBreeds" ("Id", "Name") VALUES (1, \'a\'), (417, \'b\');',
            'INSERT INTO dictionaries."PetBreeds" ("Id", "Name") VALUES (12, \'c\');',
            'INSERT INTO "Pets" ("Id", "Name") SELECT "Id", "Name" FROM "Old";',
            'INSERT INTO "Owners" ("Name") VALUES (\'x\');',
          ].join("\n"),
        ),
        migration(
          "0002",
          `SELECT setval(pg_get_serial_sequence('"Pets"', 'Id'), 5);\nALTER SEQUENCE "Pets_Id_seq" RESTART WITH 9;`,
        ),
      ],
      "postgres",
    );
    expect([...tables]).toEqual([
      [
        "dictionaries.petbreeds",
        { max: { id: 417, path: "db/0001.sql", line: 1 }, hasUnreadIds: false, sequenceReset: null },
      ],
      ["public.pets", { max: null, hasUnreadIds: true, sequenceReset: { path: "db/0002.sql", line: 1 } }],
    ]);
  });

  it("returns no table for migrations without explicit ids", () => {
    expect(getBaseExplicitIds([migration("0001", 'CREATE TABLE "Pets" ("Id" int);')], "postgres").size).toBe(
      0,
    );
  });
});

describe("applyAccept with a migrations-only basis", () => {
  const insert = (
    basis: ClassifiedFinding["basis"],
    findingClass: "needs-action" | "breaking" = "needs-action",
  ): ClassifiedFinding => {
    const [item] = classify([migration("0002", 'INSERT INTO "Breeds" ("Id") VALUES (418);')], {
      baseTables: ["public.breeds"],
    });
    if (item === undefined) throw new Error("no finding");
    item.finding.class = findingClass;
    return basis === undefined ? item : { ...item, basis };
  };
  const entry = {
    id: "insert-explicit-id",
    migration: "0002",
    basis: "migrations-only" as const,
    reason: "dictionary",
  };

  it("accepts only while the basis holds, and records why it refused", () => {
    const { findings, usage } = applyAccept(
      [
        insert({ holds: true }),
        insert({ holds: false, reason: "no writers are configured for Breeds" }),
        insert(undefined),
        insert({ holds: true }, "breaking"),
      ],
      [entry],
    );
    expect(findings.map((finding) => finding.accepted?.reason ?? null)).toEqual([
      "dictionary",
      null,
      null,
      null,
    ]);
    expect(usage).toEqual([
      {
        entry,
        count: 1,
        refusals: [
          "no writers are configured for Breeds",
          "the finding carries no migrations-only evidence",
          "the finding is breaking",
        ],
      },
    ]);
  });
});

describe("a dropped T-SQL default of an older column", () => {
  const TABLE =
    "CREATE TABLE dbo.Orders (Id int IDENTITY NOT NULL, Status int NOT NULL CONSTRAINT {c} DEFAULT (0))";
  const DROP = "ALTER TABLE [dbo].[Orders] DROP CONSTRAINT [{c}]";
  const check = (base: string[], sql: string, constraint = "DF_Orders_Status") => {
    const fill = (text: string) => text.replaceAll("{c}", constraint);
    const before = base.map((text, index) => migration(`b${index}`, fill(text), "sqlserver"));
    const migrations = [migration("0002", fill(sql), "sqlserver")];
    return classifyMigrations({
      sourceName: "app",
      dialect: "sqlserver",
      migrations,
      baseTables: getCreatedTables(before, "sqlserver"),
      baseObjects: getCreatedObjects(before, "sqlserver"),
      baseDefaults: getNamedDefaults(before, "sqlserver"),
      revision: REVISION,
    });
  };
  const LOST = "drop-default needs-action 0002: dbo.Orders.Status";

  it.each<[string, string[]]>([
    ["CREATE TABLE", [TABLE]],
    ["ADD of the column", ["ALTER TABLE dbo.Orders ADD Status int NOT NULL CONSTRAINT {c} DEFAULT (0)"]],
    ["ADD CONSTRAINT", ["ALTER TABLE dbo.Orders ADD CONSTRAINT {c} DEFAULT (0) FOR Status"]],
    [
      "a table and a column renamed later",
      [
        TABLE.replace("Status", "State").replace("dbo.Orders", "dbo.Old"),
        "EXEC sp_rename 'dbo.Old', 'Orders'\nGO\nEXEC sp_rename 'dbo.Orders.State', 'Status', 'COLUMN'",
      ],
    ],
  ])("is reported whatever its name is when the base defines it with %s", (_name, base) => {
    const items = check(base, DROP, "Zero");
    expect(summary(items)).toEqual([LOST]);
    expect(items[0]?.finding.message).toBe(
      "drops the default of dbo.Orders.Status (constraint Zero): old builds that rely on it insert NULL, or fail when the column is NOT NULL",
    );
  });

  it.each<[string, string, string]>([
    ["without its base", DROP, "DF_Orders_Status"],
    ["in the short form", "ALTER TABLE dbo.Orders DROP {c}", "DF_Orders_Status"],
    ["with the name that SQL Server gave", DROP, "DF__Orders__Statu__3B75D760"],
    ["when another column changes", `${DROP}\nALTER TABLE dbo.Orders ADD Code int NULL`, "DF_Orders_Status"],
  ])("is reported by its DF_ name %s", (_name, sql, constraint) => {
    expect(summary(check([], sql, constraint))[0]).toBe("drop-default needs-action 0002: dbo.Orders");
  });

  it.each<[string, string[], string]>([
    ["a dropped CHECK constraint", ["ALTER TABLE dbo.Orders ADD CONSTRAINT {c} CHECK (Status > 0)"], "CK_x"],
    ["a dropped constraint of unknown kind", [], "Orders_Status"],
  ])("is not seen in %s", (_name, base, constraint) => {
    expect(check(base, DROP, constraint)).toEqual([]);
  });

  const SET = "ALTER TABLE dbo.Orders ADD CONSTRAINT DF_New DEFAULT (1) FOR Status";
  it.each([
    ["the release sets a new default", `${DROP}\n${SET}`, []],
    [
      "the release sets a new default without a name",
      `${DROP}\nALTER TABLE dbo.Orders ADD DEFAULT (1) FOR [Status]`,
      [],
    ],
    [
      "the new default has the old name",
      `${DROP}\nALTER TABLE dbo.Orders ADD CONSTRAINT {c} DEFAULT (1) FOR Status`,
      [],
    ],
    [
      "the release alters the column",
      `${DROP}\nALTER TABLE dbo.Orders ALTER COLUMN Status bigint NOT NULL`,
      ["alter-column breaking 0002: dbo.Orders.Status"],
    ],
    [
      "the release drops the column",
      "ALTER TABLE dbo.Orders DROP CONSTRAINT {c}, COLUMN Status",
      ["drop-column breaking 0002: dbo.Orders.Status"],
    ],
    [
      "the release drops the table",
      `${DROP}\nDROP TABLE dbo.Orders`,
      ["drop-table breaking 0002: dbo.Orders"],
    ],
    ["the release set that default", `${SET}\nGO\nALTER TABLE dbo.Orders DROP CONSTRAINT DF_New`, []],
    [
      "the new default goes too",
      `${DROP}\n${SET}\nGO\nALTER TABLE dbo.Orders DROP CONSTRAINT DF_New`,
      [LOST],
    ],
    [
      "an add behind a condition skips the old name",
      `IF 1 = 0 ALTER TABLE dbo.Orders ADD CONSTRAINT {c} DEFAULT (1) FOR Status\n${DROP}`,
      [LOST],
    ],
  ])("counts as lost only when nothing else says so: %s", (_name, sql, expected) => {
    expect(summary(check([TABLE], sql))).toEqual(expected);
  });

  it.each([
    ["a new default", `${DROP}\n${SET}`, []],
    [
      "a dropped column",
      `${DROP}\nALTER TABLE dbo.Orders DROP COLUMN Status`,
      ["drop-column breaking 0002: dbo.Orders.Status"],
    ],
  ])("is matched to its column by name when the base does not define it: %s", (_name, sql, expected) => {
    expect(summary(check([], sql))).toEqual(expected);
    expect(summary(check([], sql, "DF__Orders__Statu__3B75D760"))).toEqual(expected);
  });

  it.each([
    ["DF_Orders_Payment_Status", "Status", [LOST.replace(/\.Status$/, "")]],
    ["DF_Orders_Payment_Status", "Payment_Status", []],
    ["DF_Sales_Orders_Status", "Status", []],
  ])(
    "matches the name %s to the new default of %s only when it is the whole column",
    (name, column, lost) => {
      const sql = `${DROP}\nALTER TABLE dbo.Orders ADD CONSTRAINT DF_New DEFAULT (1) FOR ${column}`;
      expect(summary(check([], sql, name))).toEqual(lost);
    },
  );

  it("is not reported for a constraint that the base dropped, unless the base defined it again", () => {
    const add = "ALTER TABLE dbo.Orders ADD CONSTRAINT {c} DEFAULT (0) FOR Status";
    expect(check([TABLE, DROP], DROP)).toEqual([]);
    expect(check([DROP], DROP)).toEqual([]);
    expect(summary(check([TABLE, DROP, add], DROP))).toEqual([LOST]);
  });

  it("gives no finding on a table that the release creates or only the session sees", () => {
    const own =
      "CREATE TABLE dbo.New (a int CONSTRAINT DF_a DEFAULT (0))\nALTER TABLE dbo.New DROP CONSTRAINT DF_a, DF_b";
    expect(summary(check([], own))).toEqual(["create-table safe 0002: dbo.New"]);
    expect(check([], "ALTER TABLE #t DROP CONSTRAINT DF_a")).toEqual([]);
  });

  it("leaves the block that EF Core writes before a change of a column as it was", () => {
    const lookup =
      "DECLARE @var0 sysname;\nSELECT @var0 = [d].[name] FROM [sys].[default_constraints] [d] INNER JOIN [sys].[columns] [c] ON [d].[parent_column_id] = [c].[column_id] WHERE [c].[name] = N'Status';\nIF @var0 IS NOT NULL EXEC(N'ALTER TABLE [dbo].[Orders] DROP CONSTRAINT [' + @var0 + '];');";
    expect(
      summary(check([TABLE], `${lookup}\nALTER TABLE [dbo].[Orders] ADD DEFAULT 1 FOR [Status];`)),
    ).toEqual([]);
    expect(summary(check([TABLE], `${lookup}\nALTER TABLE [dbo].[Orders] DROP COLUMN [Status];`))).toEqual([
      "drop-column breaking 0002: dbo.Orders.Status",
    ]);
  });
});

it("gives the line of the statement after a label", () => {
  const sql = "DO $$ BEGIN\n<<batch>>\n\nLOOP\n  DELETE FROM a;\nEND LOOP;\nEND $$;";
  expect(classify([migration("0002", sql)])[0]?.finding.evidence[0]?.line).toBe(5);
});

describe("getCreatedColumns", () => {
  const read = (sql: string, dialect: SqlDialect = "postgres") =>
    Object.fromEntries(
      [...getCreatedColumns([migration("1", sql, dialect)], dialect)].map(([key, names]) => [
        key,
        [...names],
      ]),
    );

  it.each<[string, SqlDialect, string, Record<string, string[]>]>([
    [
      "of a created table",
      "postgres",
      'CREATE TABLE t ("Id" int, note text);',
      { "public.t": ["id", "note"] },
    ],
    ["added and dropped", "postgres", "ALTER TABLE t ADD a int, ADD b int, DROP a;", { "public.t": ["b"] }],
    [
      "of renamed columns and tables",
      "postgres",
      "CREATE TABLE s (a int);\nALTER TABLE s RENAME a TO b;\nALTER TABLE s RENAME TO t;",
      { "public.t": ["b"] },
    ],
    ["of a dropped table", "postgres", "CREATE TABLE t (a int);\nDROP TABLE t;", {}],
    [
      "of T-SQL",
      "sqlserver",
      "CREATE TABLE dbo.T ([A] int);\nEXEC sp_rename 'dbo.T.A', 'B', 'COLUMN';\nALTER TABLE T ADD C int, D int;",
      { "dbo.t": ["b", "c", "d"] },
    ],
  ])("gives the columns %s", (_, dialect, sql, expected) => {
    expect(read(sql, dialect)).toEqual(expected);
  });

  it("keeps the class for a column that the base creates with its table, unless the release dropped it", () => {
    const baseColumns = getCreatedColumns(
      [migration("1", "CREATE TABLE t (id int, a int, b int);")],
      "postgres",
    );
    const findings = classifyMigrations({
      sourceName: "app",
      dialect: "postgres",
      migrations: [
        migration("2", "ALTER TABLE t ADD a int;\nALTER TABLE t DROP a;"),
        migration(
          "3",
          "ALTER TABLE t DROP b;\nALTER TABLE t ADD b int NOT NULL DEFAULT 1;\nALTER TABLE t ALTER b DROP DEFAULT;",
        ),
      ],
      baseTables: new Set(["public.t"]),
      baseColumns,
      baseObjects: new ObjectList(),
      revision: REVISION,
    });
    expect(summary(findings)).toEqual([
      "add-column safe 2: t.a",
      "drop-column breaking 2: t.a",
      "drop-column breaking 3: t.b",
      "add-required-column breaking 3: t.b",
      "drop-default needs-action 3: t.b",
    ]);
  });
});
