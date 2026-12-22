import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRefTree } from "../../../src/git/ref-tree.js";
import { sqlMigrationsLayer } from "../../../src/layers/sql-migrations/sql-migrations-layer.js";
import { createRepo } from "../../helpers/git-repo.js";

type Files = Record<string, string>;

let tempRoot: string;

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "compat-sql-moved-"));
});

afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

/** Runs the layer on two sets of files; a file only in `before` is gone from the revision. */
async function check(before: Files, after: Files, sources: object[]) {
  const gone = Object.keys(before).filter((path) => !(path in after));
  const repo = createRepo([
    { files: { "README.md": "app", ...before }, tag: "v1" },
    { files: { ...after, ...Object.fromEntries(gone.map((path) => [path, null])) }, tag: "v2" },
  ]);
  try {
    const opened = await Promise.all([
      openRefTree({ repoDir: repo.dir, ref: "v1", side: "base", tempRoot }),
      openRefTree({ repoDir: repo.dir, ref: "v2", side: "revision", tempRoot }),
    ]);
    if (!opened[0].ok || !opened[1].ok) throw new Error("cannot open refs");
    const result = await sqlMigrationsLayer.run({
      config: sqlMigrationsLayer.configSchema.parse({ sources }),
      base: opened[0].value,
      revision: opened[1].value,
      repoDir: repo.dir,
      tempDir: tempRoot,
      env: process.env,
      log: () => {},
    });
    if (result.status !== "ran") throw new Error(`layer status ${result.status}`);
    return result;
  } finally {
    repo.cleanup();
  }
}

/** What two deployed migrations leave behind, the statement of the release on it, and its finding. */
type Kind = {
  dialect?: "sqlserver";
  init: string;
  more: string;
  release: string;
  finding: string;
};

const TABLE = "CREATE TABLE t (id int);";
const KINDS: Record<string, Kind> = {
  table: { init: "SELECT 1;", more: TABLE, release: "DROP TABLE t;", finding: "drop-table breaking t" },
  renamed_table: {
    init: "CREATE TABLE s (id int);",
    more: "ALTER TABLE s ADD COLUMN a int;\nALTER TABLE s RENAME TO t;",
    release: "ALTER TABLE t DROP COLUMN a;",
    finding: "drop-column breaking t.a",
  },
  column: {
    init: TABLE,
    more: "ALTER TABLE t ADD COLUMN a int;",
    release: "ALTER TABLE t DROP COLUMN a;",
    finding: "drop-column breaking t.a",
  },
  column_type: {
    init: TABLE,
    more: "ALTER TABLE t ADD COLUMN a int;",
    release: "ALTER TABLE t ALTER COLUMN a TYPE text;",
    finding: "change-column-type breaking t.a",
  },
  renamed_column: {
    init: TABLE,
    more: "ALTER TABLE t ADD COLUMN a int;\nALTER TABLE t RENAME COLUMN a TO b;",
    release: "ALTER TABLE t DROP COLUMN b;",
    finding: "drop-column breaking t.b",
  },
  column_renamed_by_the_release: {
    init: TABLE,
    more: "ALTER TABLE t ADD COLUMN a int;",
    release: "ALTER TABLE t RENAME COLUMN a TO b;",
    finding: "rename-column breaking t.a",
  },
  required_column: {
    init: TABLE,
    more: "ALTER TABLE t ADD COLUMN a int NOT NULL DEFAULT 1;",
    release: "ALTER TABLE t ALTER COLUMN a DROP DEFAULT;",
    finding: "drop-default needs-action t.a",
  },
  view: {
    init: TABLE,
    more: "CREATE VIEW v AS SELECT id FROM t;",
    release: "DROP VIEW v;",
    finding: "drop-object breaking v",
  },
  renamed_view: {
    init: TABLE,
    more: "CREATE VIEW u AS SELECT id FROM t;\nALTER VIEW u RENAME TO v;",
    release: "DROP VIEW v;",
    finding: "drop-object breaking v",
  },
  function: {
    init: TABLE,
    more: "CREATE FUNCTION f(a int) RETURNS int LANGUAGE sql AS $$ SELECT a $$;",
    release: "DROP FUNCTION f(integer);",
    finding: "drop-object breaking f",
  },
  type: {
    init: TABLE,
    more: "CREATE TYPE e AS ENUM ('a');",
    release: "DROP TYPE e;",
    finding: "drop-object breaking e",
  },
  enum_value: {
    init: TABLE,
    more: "CREATE TYPE e AS ENUM ('a');",
    release: "ALTER TYPE e RENAME VALUE 'a' TO 'b';",
    finding: "enum-value-renamed breaking e",
  },
  schema: {
    init: TABLE,
    more: "CREATE SCHEMA s;",
    release: "DROP SCHEMA s;",
    finding: "drop-object breaking s",
  },
  foreign_table: {
    init: TABLE,
    more: "CREATE FOREIGN TABLE f (a int) SERVER x;",
    release: "ALTER FOREIGN TABLE f DROP COLUMN a;",
    finding: "drop-column breaking f.a",
  },
  tsql_column: {
    dialect: "sqlserver",
    init: "CREATE TABLE dbo.T (Id int);",
    more: "ALTER TABLE dbo.T ADD A int NULL;\nEXEC sp_rename 'dbo.T.A', 'B', 'COLUMN';",
    release: "ALTER TABLE dbo.T DROP COLUMN B;",
    finding: "drop-column breaking dbo.T.B",
  },
  tsql_default: {
    dialect: "sqlserver",
    init: "CREATE TABLE dbo.T (Id int);",
    more: "ALTER TABLE dbo.T ADD A int NOT NULL CONSTRAINT DF_T_A DEFAULT 0;",
    release: "ALTER TABLE dbo.T DROP CONSTRAINT DF_T_A;",
    finding: "drop-default needs-action dbo.T.A",
  },
};

type Way = {
  /** Production may not have run the files, so they count as new, with findings of their own. */
  isOutside?: true;
  base(folder: string, kind: Kind): Files;
  revision(folder: string, kind: Kind): Files;
};

/** Two files, with what stands before and after the version in their paths. */
const files =
  (path: (folder: string) => string, name = "") =>
  (folder: string, { init, more }: Kind): Files => ({
    [`${path(folder)}/V1__init${name}.sql`]: init,
    [`${path(folder)}/V2__more${name}.sql`]: more,
  });
const atRoot = files((folder) => folder);
const inOther = files((folder) => `other/${folder}`);
const withFirst =
  (way: Way["base"]): Way["base"] =>
  (folder, kind) => ({ [`${folder}/V0__first.sql`]: "SELECT 0;", ...way(folder, kind) });

const WAYS: Record<string, Way> = {
  "stay where they are": { base: atRoot, revision: atRoot },
  "move into a folder of the source": { base: atRoot, revision: files((folder) => `${folder}/2024`) },
  "move out of a folder of the source": { base: files((folder) => `${folder}/pg`), revision: atRoot },
  "get other file names": { base: atRoot, revision: files((folder) => folder, "_renamed") },
  "are squashed into one file": {
    base: atRoot,
    revision: (folder, { init, more }) => ({ [`${folder}/V1__all.sql`]: `${init}\n${more}` }),
  },
  "move to a source that had a file": {
    isOutside: true,
    base: withFirst(inOther),
    revision: withFirst(atRoot),
  },
  "move into a folder of a source that had a file": {
    isOutside: true,
    base: withFirst(inOther),
    revision: withFirst(files((folder) => `${folder}/2024`)),
  },
};

const merge = (parts: Files[]): Files => Object.assign({}, ...parts);

describe("sql-migrations: what the base's migrations made is old, however their files change", () => {
  it.each(Object.entries(WAYS))("when they %s", async (_, way) => {
    const kinds = Object.entries(KINDS);
    const before = merge(kinds.map(([name, kind]) => way.base(name, kind)));
    const after = merge(
      kinds.map(([name, kind]) => ({
        ...way.revision(name, kind),
        [`${name}/V3__release.sql`]: kind.release,
      })),
    );
    const sources = kinds.map(([name, { dialect = "postgres" }]) => ({
      name,
      dialect,
      kind: "folder",
      path: name,
    }));
    const { findings } = await check(before, after, sources);
    const released = findings.filter(({ subject }) => subject.startsWith("V3__release.sql: "));
    expect(
      released.map(
        ({ scope, id, class: level, subject }) => `${scope}: ${id} ${level} ${subject.split(": ")[1]}`,
      ),
    ).toEqual(kinds.map(([name, { finding }]) => `${name}: ${finding}`));
    const required = findings.filter(({ id }) => id === "add-required-column");
    expect(required.map(({ scope }) => scope)).toEqual(
      way.isOutside ? ["required_column", "tsql_default"] : [],
    );
  });

  it("when the blocks of an EF script get another migration id", async () => {
    const block = (id: string, sql: string) =>
      `IF NOT EXISTS (\n    SELECT * FROM [__EFMigrationsHistory]\n    WHERE [MigrationId] = N'${id}'\n)\nBEGIN\n    ${sql}\nEND;\nGO\n\n`;
    const kinds = Object.entries(KINDS).filter(([, { dialect }]) => dialect === "sqlserver");
    const path = (name: string) => `${name}.sql`;
    const before = merge(
      kinds.map(([name, { init, more }]) => ({
        [path(name)]: block("1_Init", init) + block("2_More", more),
      })),
    );
    const after = merge(
      kinds.map(([name, { init, more, release }]) => ({
        [path(name)]: block("1_Init", init) + block("2_Again", more) + block("3_Release", release),
      })),
    );
    const { findings } = await check(
      before,
      after,
      kinds.map(([name]) => ({ name, dialect: "sqlserver", kind: "ef-script", path: path(name) })),
    );
    const released = findings.filter(({ subject }) => subject.startsWith("3_Release: "));
    expect(
      released.map(({ id, class: level, subject }) => `${id} ${level} ${subject.split(": ")[1]}`),
    ).toEqual(kinds.map(([, { finding }]) => finding));
  });
});

describe("sql-migrations: tables that SQL outside the guards of an EF script creates", () => {
  it("stay old when that SQL is edited", async () => {
    const guard = `IF NOT EXISTS (SELECT * FROM [__EFMigrationsHistory] WHERE [MigrationId] = N'1_Init')\nBEGIN\n  CREATE TABLE T (Id int);\nEND;\nGO\n`;
    const audit = (columns: string) =>
      `${guard}IF OBJECT_ID('dbo.Audit') IS NULL\n  CREATE TABLE dbo.Audit (${columns});\nGO\n`;
    const { findings } = await check(
      { "ef.sql": audit("Id int, Old int") },
      { "ef.sql": `${audit("Id int")}ALTER TABLE dbo.Audit DROP COLUMN Old;\nGO\n` },
      [{ name: "ef", dialect: "sqlserver", kind: "ef-script", path: "ef.sql" }],
    );
    expect(findings.map((finding) => `${finding.id} ${finding.class}`)).toEqual([
      "create-table safe",
      "drop-column breaking",
    ]);
  });
});

describe("sql-migrations: migrations in another folder", () => {
  const SOURCE = { name: "app", dialect: "postgres", kind: "folder", path: "db" };
  const DROP = "ALTER TABLE t DROP COLUMN legacy;";
  const list = (findings: { id: string; class: string; subject: string }[]) =>
    findings.map((finding) => `${finding.id} ${finding.class} ${finding.subject}`);

  it("gives no finding for the old statements of a moved file, only one that it moved", async () => {
    const { findings, notes } = await check(
      { "db/V1__init.sql": TABLE, "db/V2__drop.sql": DROP },
      {
        "db/2024/V1__init.sql": TABLE,
        "db/2024/V2__drop.sql": DROP,
        "db/2025/V3__add.sql": "ALTER TABLE t ADD COLUMN a int;",
      },
      [SOURCE],
    );
    expect(list(findings)).toEqual([
      "add-column safe 2025/V3__add.sql: t.a",
      "migration-removed needs-action V1__init.sql",
      "migration-removed needs-action V2__drop.sql",
    ]);
    expect(findings[1]?.message).toContain("is in another folder of the revision, unchanged");
    expect(findings[1]?.message).toContain("if production has not run it");
    expect(notes).toEqual(['source "app": 1 new migration(s), 1 statement(s) read']);
  });

  it("names every folder outside the source that files came from, and counts the files as new", async () => {
    const { findings, notes } = await check(
      { "db/1_a.sql": "SELECT 1;", "x/2_b.sql": TABLE, "y/3_c.sql": DROP, "y/4_d.sql": "SELECT 4;" },
      { "db/1_a.sql": "SELECT 1;", "db/2_b.sql": TABLE, "db/3_c.sql": DROP, "db/4_d.sql": "SELECT 5;" },
      [SOURCE],
    );
    expect(list(findings)).toEqual([
      "create-table safe 2_b.sql: t",
      "drop-column breaking 3_c.sql: t.legacy",
    ]);
    const outside = (from: string) =>
      `source "app": 1 migration(s) came from ${from}); production may or may not have run them, so they count as new, and what they create as old for the others`;
    expect(notes).toEqual([
      'source "app": 3 new migration(s), 3 statement(s) read',
      outside("x, outside the source at the base (2_b.sql"),
      outside("y, outside the source at the base (3_c.sql"),
    ]);
  });

  it.each([
    ["changed", "db/V2__drop.sql", "db/2024/V2__drop.sql", `${DROP}\nDROP TABLE u;`],
    ["got another name", "db/V2__drop.sql", "db/2024/V5__drop.sql", DROP],
    ["is known by its folder", "db/2_drop/migration.sql", "db/5_drop/migration.sql", DROP],
  ])("reads a moved file that also %s as a new one", async (_, from, to, sql) => {
    const { findings } = await check(
      { "db/V1__init.sql": TABLE, [from]: DROP },
      { "db/V1__init.sql": TABLE, [to]: sql },
      [SOURCE],
    );
    expect(list(findings)).toContain(`drop-column breaking ${to.slice(3)}: t.legacy`);
  });

  it("counts a migration as moved once", async () => {
    const { findings } = await check(
      { "db/V1__init.sql": TABLE, "db/V2__drop.sql": DROP },
      { "db/V1__init.sql": TABLE, "db/a/V2__drop.sql": DROP, "db/b/V2__drop.sql": DROP },
      [SOURCE],
    );
    expect(list(findings)).toEqual([
      "drop-column breaking b/V2__drop.sql: t.legacy",
      "migration-removed needs-action V2__drop.sql",
    ]);
  });

  it("does not report a file that stays in the old folder as removed", async () => {
    const { findings } = await check(
      { "app/1_a.sql": TABLE, "app/seed/2_s.sql": "SELECT 1;" },
      { "db/1_a.sql": TABLE, "app/seed/2_s.sql": "SELECT 1;" },
      [SOURCE],
    );
    expect(findings).toEqual([]);
  });
});

describe("sql-migrations: files kept outside the source until their release", () => {
  const SOURCE = { name: "app", dialect: "postgres", kind: "folder", path: "db/migrations" };
  const FIRST = "db/migrations/V1__init.sql";
  const DROP = "ALTER TABLE t DROP COLUMN legacy;";
  const INVOICES = "CREATE TABLE invoices (id int, n text);";
  const getClasses = (findings: { scope: string; id: string; class: string; subject: string }[]) =>
    findings.map((finding) => `${finding.scope}: ${finding.id} ${finding.class} ${finding.subject}`);

  type Case = { from: Files; to: Files; source?: object; expected: string[] };
  /** Every case has `FIRST` at both refs. */
  const CASES: Record<string, Case> = {
    "a Flyway file": {
      from: { "db/contract/V3__drop.sql": DROP },
      to: { "db/migrations/V3__drop.sql": DROP },
      expected: ["drop-column breaking V3__drop.sql: t.legacy"],
    },
    "one of two files with a timestamp": {
      from: { "db/pending/20240301_drop.sql": DROP, "db/pending/20240401_x.sql": "DROP TABLE t;" },
      to: { "db/migrations/20240301_drop.sql": DROP, "db/pending/20240401_x.sql": "DROP TABLE t;" },
      expected: ["drop-column breaking 20240301_drop.sql: t.legacy"],
    },
    "a Prisma folder": {
      from: { "db/contract/20240301_drop/migration.sql": DROP },
      to: { "db/migrations/20240301_drop/migration.sql": DROP },
      expected: ["drop-column breaking 20240301_drop/migration.sql: t.legacy"],
    },
    "a file that goes to a folder of the source": {
      from: { "db/later/V3__drop.sql": DROP },
      to: { "db/migrations/2024/V3__drop.sql": DROP },
      expected: ["drop-column breaking 2024/V3__drop.sql: t.legacy"],
    },
    "a file beside an ordinary new one": {
      from: { "db/later/V4__drop.sql": DROP },
      to: { "db/migrations/V3__i.sql": "CREATE INDEX i ON t (id);", "db/migrations/V4__drop.sql": DROP },
      expected: ["create-index safe V3__i.sql: t", "drop-column breaking V4__drop.sql: t.legacy"],
    },
    "a file that was edited on the way, beside one that was not": {
      from: { "db/later/V3__a.sql": "SELECT 1;", "db/later/V4__drop.sql": "SELECT 2;" },
      to: { "db/migrations/V3__a.sql": "SELECT 1;", "db/migrations/V4__drop.sql": DROP },
      expected: ["drop-column breaking V4__drop.sql: t.legacy"],
    },
    "a file that `include` left out": {
      from: { "db/contract/V3__inv.sql": INVOICES },
      to: { "db/migrations/V3__inv.sql": INVOICES, "db/migrations/V4__drop.sql": "DROP TABLE invoices;" },
      source: { path: "db", include: ["migrations/**/*.sql"] },
      expected: [
        "create-table safe migrations/V3__inv.sql: invoices",
        "drop-table breaking migrations/V4__drop.sql: invoices",
      ],
    },
    "a file whose table a new one changes": {
      from: { "db/drafts/V2__inv.sql": INVOICES },
      to: {
        "db/migrations/V2__inv.sql": INVOICES,
        "db/migrations/V3__n.sql": "ALTER TABLE invoices ALTER COLUMN n SET NOT NULL;",
      },
      expected: ["create-table safe V2__inv.sql: invoices", "set-not-null breaking V3__n.sql: invoices.n"],
    },
    "a file that made a column before it was edited": {
      from: { "db/later/V2__a.sql": "SELECT 1;", "db/later/V3__c.sql": "ALTER TABLE t ADD COLUMN c int;" },
      to: {
        "db/migrations/V2__a.sql": "SELECT 1;",
        "db/migrations/V3__c.sql": "ALTER TABLE t ADD COLUMN c int; ALTER TABLE t DROP COLUMN c;",
      },
      expected: ["add-column safe V3__c.sql: t.c", "drop-column breaking V3__c.sql: t.c"],
    },
    "a column that a later file renames and another drops": {
      from: { "db/later/V2__c.sql": "ALTER TABLE t ADD COLUMN c int;" },
      to: {
        "db/migrations/V2__c.sql": "ALTER TABLE t ADD COLUMN c int;",
        "db/migrations/V3__rename.sql": "ALTER TABLE t RENAME COLUMN c TO d;",
        "db/migrations/V4__drop.sql": "ALTER TABLE t DROP COLUMN d;",
      },
      expected: [
        "add-column safe V2__c.sql: t.c",
        "rename-column breaking V3__rename.sql: t.c",
        "drop-column breaking V4__drop.sql: t.d",
      ],
    },
    "a file that changes only what it makes": {
      from: {
        "db/later/V2__own.sql": `${INVOICES} ALTER TABLE invoices ALTER COLUMN n SET NOT NULL; CREATE VIEW v AS SELECT 1; ALTER VIEW v RENAME TO w; CREATE TYPE e AS ENUM ('a'); ALTER TYPE e RENAME VALUE 'a' TO 'b'; ALTER TABLE t ADD COLUMN c int; ALTER TABLE t ALTER COLUMN c TYPE bigint;`,
      },
      to: {
        "db/migrations/V2__own.sql": `${INVOICES} ALTER TABLE invoices ALTER COLUMN n SET NOT NULL; CREATE VIEW v AS SELECT 1; ALTER VIEW v RENAME TO w; CREATE TYPE e AS ENUM ('a'); ALTER TYPE e RENAME VALUE 'a' TO 'b'; ALTER TABLE t ADD COLUMN c int; ALTER TABLE t ALTER COLUMN c TYPE bigint;`,
      },
      expected: [
        "create-table safe V2__own.sql: invoices",
        "set-not-null safe V2__own.sql: invoices.n",
        "add-column safe V2__own.sql: t.c",
        "change-column-type safe V2__own.sql: t.c",
      ],
    },
  };

  it.each(Object.entries(CASES))("gives the findings of a new migration for %s", async (_, item) => {
    const first = { [FIRST]: "CREATE TABLE t (id int, legacy text);" };
    const { findings, notes } = await check({ ...first, ...item.from }, { ...first, ...item.to }, [
      { ...SOURCE, ...item.source },
    ]);
    expect(getClasses(findings)).toEqual(item.expected.map((finding) => `app: ${finding}`));
    expect(notes?.filter((note) => note.includes("outside the source at the base"))).toHaveLength(1);
  });

  it.each<[string, Files, string, boolean]>([
    ["", {}, "no base code outside the migrations matches the writers of t", true],
    [
      ", unlike a seed in the folder they came from",
      { "db/contract/seed.sql": "INSERT INTO t (id) VALUES (3);" },
      "base code outside the migrations writes t (db/contract/seed.sql:1)",
      false,
    ],
  ])(
    "does not take them for writers of a table outside the migrations%s",
    async (_, more, message, isAccepted) => {
      const insert = "INSERT INTO t (id) VALUES (2);";
      const base = {
        [FIRST]: "CREATE TABLE t (id int); INSERT INTO t (id) VALUES (1);",
        "src/app.ts": "export {};",
        ...more,
      };
      const { findings } = await check(
        { ...base, "db/contract/V2__two.sql": insert },
        { ...base, "db/migrations/V2__two.sql": insert },
        [
          {
            ...SOURCE,
            writers: [{ table: "t", files: ["db/**/*.sql", "src/**"], patterns: ["INSERT INTO t "] }],
            accept: [
              {
                id: "insert-explicit-id",
                migration: "V2__two.sql",
                basis: "migrations-only",
                reason: "dictionary rows",
              },
            ],
          },
        ],
      );
      expect(getClasses(findings)).toEqual(["app: insert-explicit-id needs-action V2__two.sql: t"]);
      expect(findings[0]?.message).toContain(message);
      expect(findings[0]?.accepted !== undefined).toBe(isAccepted);
    },
  );

  it("judges the file that each of two sources gives the other", async () => {
    const init = {
      "a/V1__t.sql": "CREATE TABLE t (id int, legacy text);",
      "b/V1__u.sql": "CREATE TABLE u (id int);",
    };
    const { findings } = await check(
      { ...init, "a/V2__drop.sql": DROP, "b/V3__gone.sql": "DROP TABLE u;" },
      { ...init, "b/V2__drop.sql": DROP, "a/V3__gone.sql": "DROP TABLE u;" },
      ["a", "b"].map((name) => ({ ...SOURCE, name, path: name })),
    );
    expect(getClasses(findings)).toEqual([
      "a: drop-table breaking V3__gone.sql: u",
      "a: migration-removed needs-action V2__drop.sql",
      "b: drop-column breaking V2__drop.sql: t.legacy",
      "b: migration-removed needs-action V3__gone.sql",
    ]);
  });

  it("reads them as new when the source moves in the same release", async () => {
    const init = { "V1__a.sql": "CREATE TABLE t (id int, legacy text);", "V2__b.sql": "SELECT 2;" };
    const inFolder = (folder: string) =>
      Object.fromEntries(Object.entries(init).map(([name, sql]) => [`${folder}/${name}`, sql]));
    const { findings, notes } = await check(
      { ...inFolder("old"), "contract/V3__drop.sql": DROP },
      { ...inFolder("db/migrations"), "db/migrations/V3__drop.sql": DROP },
      [SOURCE],
    );
    expect(getClasses(findings)).toEqual(["app: drop-column breaking V3__drop.sql: t.legacy"]);
    expect(notes?.[1]).toBe('source "app": the revision moved the folder; the base\'s migrations are in old');
  });
});
