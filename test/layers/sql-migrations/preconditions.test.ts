import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRefTree, type RefTree } from "../../../src/git/ref-tree.js";
import { classifyMigrations } from "../../../src/layers/sql-migrations/classify.js";
import { ObjectList } from "../../../src/layers/sql-migrations/object-list.js";
import {
  applyPreconditions,
  getPreconditionTables,
  parsePreconditionsOutput,
  preconditionsSchema,
} from "../../../src/layers/sql-migrations/preconditions.js";
import { sqlMigrationsLayer } from "../../../src/layers/sql-migrations/sql-migrations-layer.js";
import { parseName } from "../../../src/sql/identifiers.js";
import { type SqlDialect, splitStatements } from "../../../src/sql/statements.js";
import { createRepo, type TestRepo } from "../../helpers/git-repo.js";

const INSERTS = 'INSERT INTO dictionaries."PetBreeds" ("Id", "Name") VALUES (418, \'a\'), (496, \'b\');';
const SETVAL = `SELECT setval(pg_get_serial_sequence('dictionaries."PetBreeds"', 'Id'), (SELECT MAX("Id") FROM dictionaries."PetBreeds"));`;

describe("parsePreconditionsOutput", () => {
  it("reads table and max id lines, empty tables, and skips everything else, an empty max included", () => {
    const maxIds = parsePreconditionsOutput(
      'dictionaries.PetBreeds\t417\r\n\n# comment\n"Pets"\t\n"Toys"\tnull\nOther\tNULL\nnoise line\nBad\tx\nMore\t1\t2\n',
      "postgres",
    );
    expect([...maxIds]).toEqual([
      ["dictionaries.petbreeds", 417],
      ["public.toys", null],
      ["public.other", null],
    ]);
  });

  it("rejects an empty command and a timeout above an hour", () => {
    expect(preconditionsSchema.safeParse({ run: "" }).success).toBe(false);
    expect(preconditionsSchema.safeParse({ run: "x", timeoutSeconds: 3601 }).success).toBe(false);
  });
});

/** A classified explicit-id insert of id 5. */
const insert = (isSequenceMoved: boolean, table = "T") => ({
  migration: "0002",
  object: "T",
  finding: {
    layer: "sql-migrations",
    scope: "db",
    id: "insert-explicit-id",
    subject: "0002: T",
    class: "needs-action" as const,
    message: "m",
    evidence: [],
  },
  explicitIds: {
    table: parseName(table, "postgres"),
    ids: { column: "Id", rows: 1, range: { first: 5, last: 5 } },
    isSequenceMoved,
  },
});

describe("applyPreconditions", () => {
  it("keeps an insert without a sequence move needs-action, and reads an empty table as below the first id", () => {
    const items = [insert(false), insert(true)];
    applyPreconditions(items, new Map([["public.t", null]]));
    expect(items.map(({ finding }) => [finding.class, finding.message])).toEqual([
      [
        "needs-action",
        "m; production T is empty (preconditions command); the identity sequence half remains",
      ],
      ["safe", "m; production T is empty (preconditions command)"],
    ]);
  });
});

describe("applyPreconditions on inserts that existing rows cannot break", () => {
  const VALUES = "(3, 'Admin'), (418, 'Auditor')";
  const getClasses = (sql: string, dialect: SqlDialect) => {
    const items = classifyMigrations({
      sourceName: "db",
      dialect,
      migrations: [{ id: "2", path: "db/2.sql", statements: splitStatements(sql, dialect) }],
      baseTables: new Set(["public.roles", "dbo.roles"]),
      baseObjects: new ObjectList(),
      revision: { side: "revision", ref: "v2", commit: "c" },
    });
    applyPreconditions(items, new Map([[dialect === "postgres" ? "public.roles" : "dbo.roles", 417]]));
    return items.map(({ finding }) => finding).filter((finding) => finding.id === "insert-explicit-id");
  };

  it.each<[string, SqlDialect, string]>([
    [
      "an upsert on the id",
      "postgres",
      `INSERT INTO roles (id, name) VALUES ${VALUES} ON CONFLICT ("id") DO UPDATE SET name = EXCLUDED.name;`,
    ],
    [
      "ON CONFLICT DO NOTHING",
      "postgres",
      `INSERT INTO roles (id, name) VALUES ${VALUES} ON CONFLICT DO NOTHING;`,
    ],
    [
      "a DO block that checks the id",
      "postgres",
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM roles WHERE id = 3) THEN INSERT INTO roles (id, name) VALUES (3, 'x'); END IF; END $$;",
    ],
    [
      "a T-SQL block that checks one of the ids",
      "sqlserver",
      `IF NOT EXISTS (SELECT 1 FROM [dbo].[Roles] WHERE [Id] IN (418, 3))\nBEGIN\n  SET IDENTITY_INSERT dbo.Roles ON\n  INSERT INTO dbo.Roles (Id, Name)\n  VALUES ${VALUES}\n  SET IDENTITY_INSERT dbo.Roles OFF\nEND`,
    ],
    [
      "a T-SQL check of the whole table",
      "sqlserver",
      `IF NOT EXISTS (SELECT 1 FROM Roles) INSERT INTO Roles (Id, Name) VALUES ${VALUES}`,
    ],
    [
      "a DELETE of the whole table",
      "postgres",
      `DELETE FROM "Roles";\nINSERT INTO "Roles" ("Id", "Name") VALUES ${VALUES};`,
    ],
    [
      "a DELETE of the same ids",
      "sqlserver",
      `DELETE dbo.Roles WHERE [Id] IN (418, 7);\nDELETE FROM Roles WHERE Id = 3;\nINSERT INTO Roles (Id, Name) VALUES ${VALUES}`,
    ],
  ])("keeps %s needs-action when production may have the rows", (_, dialect, sql) => {
    const findings = getClasses(sql, dialect);
    expect(findings.map((finding) => finding.class)).toEqual(["needs-action"]);
    expect(findings[0]?.message).toMatch(
      /; production max\(id\) = 417 >= 3, so production may have these rows; the migration skips, updates or deletes them first \(preconditions command\)$/i,
    );
  });

  it.each<[string, SqlDialect, string]>([
    [
      "ON CONFLICT on another column",
      "postgres",
      `INSERT INTO roles (id, name) VALUES ${VALUES} ON CONFLICT (name) DO NOTHING;`,
    ],
    [
      "ON CONFLICT inside a value",
      "postgres",
      "INSERT INTO roles (id, name) VALUES (3, 'x ON CONFLICT DO NOTHING');",
    ],
    [
      "a DELETE of only some of the ids",
      "postgres",
      `DELETE FROM roles WHERE id IN (3);\nINSERT INTO roles (id, name) VALUES ${VALUES};`,
    ],
    [
      "a DELETE with another condition",
      "postgres",
      `DELETE FROM roles WHERE id IN (3, 418) AND name = 'x';\nINSERT INTO roles (id, name) VALUES ${VALUES};`,
    ],
    [
      "a DELETE after the insert",
      "postgres",
      `INSERT INTO roles (id, name) VALUES ${VALUES};\nDELETE FROM roles;`,
    ],
    [
      "a second insert without a guard",
      "postgres",
      "INSERT INTO roles (id) VALUES (3) ON CONFLICT DO NOTHING; INSERT INTO roles (id) VALUES (4);",
    ],
    [
      "a check of another id",
      "sqlserver",
      "IF NOT EXISTS (SELECT 1 FROM Roles WHERE Id = 3) INSERT INTO Roles (Id) VALUES (3)\nINSERT INTO Roles (Id) VALUES (4)",
    ],
    [
      "a check of another column",
      "sqlserver",
      "IF NOT EXISTS (SELECT 1 FROM Roles WHERE Name = N'x' AND TypeId = 3) INSERT INTO Roles (Id) VALUES (3)",
    ],
    [
      "a check of another table",
      "sqlserver",
      "IF NOT EXISTS (SELECT 1 FROM Users) INSERT INTO Roles (Id) VALUES (3)",
    ],
  ])("keeps %s breaking", (_, dialect, sql) => {
    expect(getClasses(sql, dialect).map((finding) => finding.class)).toEqual(["breaking"]);
  });
});

describe("getPreconditionTables", () => {
  const LISTED = ["dictionaries.PetBreeds", '"_tmp$1"', '"Größe"'];
  const UNLISTED = ['"T; SELECT 1"', '"a\nb"', '"a""b"', '"a-b"', '"a.b"', 'app."x y"', '"1a"'];

  it("passes on only plain table names", () => {
    const items = [...LISTED, ...UNLISTED].map((table) => insert(true, table));
    expect(getPreconditionTables(items)).toEqual(["dictionaries.PetBreeds", "_tmp$1", "Größe"]);
  });

  it("leaves a table with another name unresolved, whatever the command prints", () => {
    const items = UNLISTED.map((table) => insert(true, table));
    applyPreconditions(items, new Map(UNLISTED.map((table) => [parseName(table, "postgres").key, 1])));
    for (const { finding } of items) {
      expect([finding.class, finding.message]).toEqual([
        "needs-action",
        "m; the table name has characters that are not passed to the preconditions command",
      ]);
    }
  });
});

describe("sql-migrations preconditions", () => {
  let repo: TestRepo;
  let tempRoot: string;
  let base: RefTree;
  let revision: RefTree;

  beforeAll(async () => {
    repo = createRepo([
      {
        files: { "db/0001.sql": 'CREATE TABLE dictionaries."PetBreeds" ("Id" int, "Name" text);' },
        tag: "v1",
      },
      {
        files: { "db/0002.sql": `${INSERTS}\n${SETVAL}`, "plain/0001.sql": "SELECT 1;" },
        tag: "v2",
      },
    ]);
    tempRoot = await mkdtemp(join(tmpdir(), "compat-sql-preconditions-"));
    const opened = await Promise.all([
      openRefTree({ repoDir: repo.dir, ref: "v1", side: "base", tempRoot }),
      openRefTree({ repoDir: repo.dir, ref: "v2", side: "revision", tempRoot }),
    ]);
    if (!opened[0].ok || !opened[1].ok) throw new Error("cannot open refs");
    base = opened[0].value;
    revision = opened[1].value;
  });

  afterAll(async () => {
    repo.cleanup();
    await rm(tempRoot, { recursive: true, force: true });
  });

  const run = async (run: string, path = "db") => {
    const result = await sqlMigrationsLayer.run({
      config: sqlMigrationsLayer.configSchema.parse({
        sources: [{ name: "db", dialect: "postgres", kind: "folder", path, preconditions: { run } }],
      }),
      base,
      revision,
      repoDir: repo.dir,
      tempDir: tempRoot,
      env: process.env,
      log: () => {},
    });
    if (result.status !== "ran") throw new Error(`layer status ${result.status}`);
    return result;
  };

  const HEAD =
    "inserts 2 row(s) into dictionaries.PetBreeds with explicit Id 418-496; precondition: production max(Id) < 418; the migration moves the identity sequence past them";

  const NO_BASE_IDS = "the base migrations insert no explicit ids into dictionaries.PetBreeds";

  it("turns the insert safe when production max(Id) is below the first id, reading COMPAT_TABLES", async () => {
    const result = await run(`printf '%s\\t417\\n' "$COMPAT_TABLES"`);
    expect(result.findings.map((finding) => [finding.id, finding.class, finding.message])).toEqual([
      ["insert-explicit-id", "safe", `${HEAD}; production max(Id) = 417 < 418 (preconditions command)`],
    ]);
    expect(result.notes).toContain('source "db": preconditions command listed 1 table(s)');
  });

  it("turns the insert breaking when production max(Id) reaches the first id", async () => {
    const result = await run("printf 'dictionaries.PetBreeds\\t420\\n'");
    expect(result.findings.map((finding) => [finding.class, finding.message])).toEqual([
      ["breaking", `${HEAD}; production max(Id) = 420 >= 418, the insert collides (preconditions command)`],
    ]);
  });

  it("keeps the class when the table is not listed or the command fails", async () => {
    const missing = await run("printf 'other\\t1\\n'");
    expect(missing.findings.map((finding) => [finding.class, finding.message])).toEqual([
      [
        "needs-action",
        `${HEAD}; dictionaries.PetBreeds not listed by the preconditions command; ${NO_BASE_IDS}`,
      ],
    ]);
    const failed = await run("echo secret; exit 3");
    expect(failed.findings.map((finding) => [finding.class, finding.message])).toEqual([
      ["needs-action", `${HEAD}; ${NO_BASE_IDS}`],
    ]);
    expect(failed.notes).toContain(
      'source "db": preconditions command exited 3; explicit-id inserts stay unresolved',
    );
  });

  it("does not run the command without an explicit-id insert", async () => {
    const result = await run("touch ran.txt", "plain");
    expect(result.findings).toEqual([]);
    expect(existsSync(join(repo.dir, "ran.txt"))).toBe(false);
  });
});
