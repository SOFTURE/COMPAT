import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRefTree, type RefTree } from "../../../src/git/ref-tree.js";
import { sqlMigrationsLayer } from "../../../src/layers/sql-migrations/sql-migrations-layer.js";
import { createRepo, type TestRepo } from "../../helpers/git-repo.js";

let repo: TestRepo;
let tempRoot: string;
let base: RefTree;
let revision: RefTree;

beforeAll(async () => {
  repo = createRepo([
    { files: { "a/0001.sql": "CREATE TABLE t (id int);", "a/0002.sql": "SELECT 1;" }, tag: "v1" },
    { files: { "a/0002.sql": null, "a/0003.sql": "ALTER TABLE t DROP COLUMN x;" }, tag: "v2" },
  ]);
  tempRoot = await mkdtemp(join(tmpdir(), "compat-sql-layer-"));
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

const run = (config: unknown) =>
  sqlMigrationsLayer.run({
    config: sqlMigrationsLayer.configSchema.parse(config),
    base,
    revision,
    repoDir: repo.dir,
    tempDir: tempRoot,
    env: process.env,
    log: () => {},
  });

describe("sql-migrations layer", () => {
  it("reports findings and notes per source", async () => {
    const result = await run({
      sources: [
        {
          name: "a",
          dialect: "postgres",
          kind: "folder",
          path: "a",
          accept: [{ id: "drop-column", migration: "0009.sql", reason: "old" }],
        },
      ],
    });
    expect(result.status).toBe("ran");
    if (result.status === "skipped") return;
    expect(
      result.findings.map((finding) => [finding.scope, finding.id, finding.class, finding.subject]),
    ).toEqual([
      ["a", "drop-column", "breaking", "0003.sql: t.x"],
      ["a", "migration-removed", "needs-action", "0002.sql"],
    ]);
    expect(result.findings[1]?.evidence).toEqual([
      { side: "base", ref: "v1", commit: base.commit, path: "a/0002.sql" },
    ]);
    expect(result.notes).toEqual([
      'source "a": 1 new migration(s), 1 statement(s) read',
      'source "a": accept entry drop-column in 0009.sql matched nothing; remove it if the change is gone',
    ]);
  });

  it("fails with the findings of the sources that worked", async () => {
    const result = await run({
      sources: [
        { name: "a", dialect: "postgres", kind: "folder", path: "a" },
        { name: "missing", dialect: "postgres", kind: "ef-script", path: "db/none.sql" },
      ],
    });
    expect(result.status).toBe("failed");
    if (result.status !== "failed") return;
    expect(result.error).toBe('source "missing": EF script db/none.sql does not exist at revision v2');
    expect(result.findings).toHaveLength(2);
  });
});

describe("sql-migrations layer without migrations at the base path", () => {
  const INIT = "CREATE TABLE users (id int PRIMARY KEY, legacy text);";
  const DROP = "-- unused since 2.1\nALTER TABLE users DROP COLUMN legacy;";
  const efBlock = (id: string, sql: string) =>
    `IF NOT EXISTS (\n    SELECT * FROM [__EFMigrationsHistory]\n    WHERE [MigrationId] = N'${id}'\n)\nBEGIN\n    ${sql}\nEND;\nGO\n\n`;

  type Files = Record<string, string | null>;

  async function check(before: Files, after: Files, source: object) {
    const other = createRepo([
      { files: { "README.md": "app", ...before }, tag: "v1" },
      { files: after, tag: "v2" },
    ]);
    try {
      const opened = await Promise.all([
        openRefTree({ repoDir: other.dir, ref: "v1", side: "base", tempRoot }),
        openRefTree({ repoDir: other.dir, ref: "v2", side: "revision", tempRoot }),
      ]);
      if (!opened[0].ok || !opened[1].ok) throw new Error("cannot open refs");
      const result = await sqlMigrationsLayer.run({
        config: sqlMigrationsLayer.configSchema.parse({
          sources: [{ name: "app", dialect: "postgres", ...source }],
        }),
        base: opened[0].value,
        revision: opened[1].value,
        repoDir: other.dir,
        tempDir: tempRoot,
        env: process.env,
        log: () => {},
      });
      if (result.status !== "ran") throw new Error(`layer status ${result.status}`);
      return {
        findings: result.findings.map((finding) => `${finding.id} ${finding.class} ${finding.subject}`),
        full: result.findings,
        notes: result.notes,
      };
    } finally {
      other.cleanup();
    }
  }

  const FOLDER = { kind: "folder", path: "api/db" };
  const MISSING_NOTE =
    'source "app": the base holds no migration of this source, so all of them count as new';

  it("treats the migrations of a moved folder as deployed", async () => {
    const { findings, full, notes } = await check(
      { "db/1/up.sql": INIT, "db/2/up.sql": "SELECT 1;", "db/3/up.sql": "SELECT 1;" },
      {
        "db/1/up.sql": null,
        "db/2/up.sql": null,
        "db/3/up.sql": null,
        "api/db/1/up.sql": INIT,
        "api/db/2/up.sql": "SELECT 2;",
        "api/db/4/up.sql": DROP,
      },
      FOLDER,
    );
    expect(findings).toEqual([
      "drop-column breaking 4/up.sql: users.legacy",
      "migration-modified needs-action 2/up.sql",
      "migration-removed needs-action 3/up.sql",
    ]);
    expect(full.map((finding) => finding.evidence[0]?.path)).toEqual([
      "api/db/4/up.sql",
      "api/db/2/up.sql",
      "db/3/up.sql",
    ]);
    expect(notes).toEqual([
      'source "app": 1 new migration(s), 1 statement(s) read',
      'source "app": the revision moved the folder; the base\'s migrations are in db',
    ]);
  });

  it("does not take a folder that the revision still has for the moved one", async () => {
    const { findings, notes } = await check(
      { "other/db/1.sql": INIT },
      { "api/db/1.sql": INIT, "api/db/2.sql": "CREATE INDEX i ON users (legacy);" },
      FOLDER,
    );
    expect(findings).toEqual(["create-table safe 1.sql: users", "create-index safe 2.sql: users"]);
    expect(notes).toContain(MISSING_NOTE);
  });

  it("gives one breaking finding when an EF script is committed first in this release", async () => {
    const script = [
      efBlock("1_Init", "CREATE TABLE [Users] ([Id] int NOT NULL, [Legacy] nvarchar(max) NULL, [A] int);"),
      efBlock("2_Drop", "ALTER TABLE [Users] DROP COLUMN [Legacy];"),
      efBlock("3_Rename", "EXEC sp_rename N'[Users].[A]', N'B', 'COLUMN';"),
    ].join("");
    const { findings, full, notes } = await check(
      {},
      { "db/ef.sql": script },
      { kind: "ef-script", path: "db/ef.sql", dialect: "sqlserver" },
    );
    expect(findings).toEqual([
      "create-table safe 1_Init: Users",
      "drop-column safe 2_Drop: Users.Legacy",
      "rename-column safe 3_Rename: Users.A",
      "base-migrations-missing breaking db/ef.sql",
    ]);
    expect(full[3]?.message).toBe(
      "the base holds no migration of this source, so old and new migrations cannot be told apart: 2 statement(s) are safe only if production does not have what they change yet, and break the base build otherwise; the first is drop-column in 2_Drop: Users.Legacy. Check the migrations that production has not run, then accept this finding once",
    );
    expect(full[3]?.evidence).toEqual(full[1]?.evidence);
    expect(notes).toContain(MISSING_NOTE);
  });

  it.each([
    ["a column added and dropped", "ALTER TABLE a ADD COLUMN b int;\nALTER TABLE a DROP COLUMN b;"],
    ["a renamed type", "CREATE TYPE t AS ENUM ('a');\nALTER TYPE t RENAME TO u;"],
    [
      "a required column in two steps",
      "CREATE TABLE a (id int);\nALTER TABLE a ADD b int NOT NULL DEFAULT 1;\nALTER TABLE a ALTER b DROP DEFAULT;",
    ],
  ])("counts %s as not proven new", async (_, sql) => {
    const { findings } = await check({}, { "api/db/1.sql": sql }, FOLDER);
    expect(findings.filter((finding) => finding.includes("breaking"))).toEqual([
      "base-migrations-missing breaking api/db",
    ]);
  });

  it("only notes the missing base when nothing would be breaking", async () => {
    const sql = `${INIT}\nCREATE UNIQUE INDEX i ON users (legacy);`;
    const { findings, notes } = await check({}, { "api/db/1.sql": sql }, FOLDER);
    expect(findings).toEqual(["create-table safe 1.sql: users", "add-unique-index safe 1.sql: users"]);
    expect(notes).toContain(MISSING_NOTE);
  });

  it("knows a view of the base that a CASCADE dropped unseen", async () => {
    const { findings } = await check(
      { "api/db/1.sql": "CREATE TABLE a (id int);\nCREATE VIEW v AS SELECT id FROM a;" },
      { "api/db/2.sql": "DROP TABLE a CASCADE;\nCREATE VIEW v AS SELECT 1 AS id;\nDROP VIEW v;" },
      FOLDER,
    );
    expect(findings).toEqual(["drop-table breaking 2.sql: a", "drop-object breaking 2.sql: v"]);
  });

  it("is accepted by the source's path", async () => {
    const accept = [{ id: "base-migrations-missing", migration: "api/db", reason: "checked for 2.4" }];
    const after = { "api/db/1.sql": INIT, "api/db/2.sql": DROP };
    const { full } = await check({}, after, { ...FOLDER, accept });
    expect(full.map((finding) => [finding.id, finding.accepted])).toEqual([
      ["create-table", undefined],
      ["drop-column", undefined],
      ["base-migrations-missing", { reason: "checked for 2.4" }],
    ]);
  });

  it("knows the T-SQL defaults that the base defines", async () => {
    const { findings } = await check(
      {
        "api/db/0001.sql": "CREATE TABLE dbo.Orders (Status int NOT NULL CONSTRAINT Zero DEFAULT (0))\nGO\n",
      },
      { "api/db/0002.sql": "ALTER TABLE [dbo].[Orders] DROP CONSTRAINT [Zero];\nGO\n" },
      { ...FOLDER, dialect: "sqlserver" },
    );
    expect(findings).toEqual(["drop-default needs-action 0002.sql: dbo.Orders.Status"]);
  });

  it.each(["V1__init.sql", "R__views.sql"])(
    "takes %s for unchanged when only its line endings or byte order mark differ",
    async (name) => {
      const windows = `\uFEFF${INIT}\nSELECT 1;\n`.replaceAll("\n", "\r\n");
      const { findings } = await check(
        { [`api/db/${name}`]: `${INIT}\nSELECT 1;\n` },
        { [`api/db/${name}`]: windows },
        FOLDER,
      );
      expect(findings).toEqual([]);
    },
  );

  it("takes a migration for deployed whose line endings changed with the move of its folder", async () => {
    const { findings } = await check(
      { "db/0001.sql": `${INIT}\n`, "db/0002.sql": `${DROP}\n` },
      {
        "db/0001.sql": null,
        "db/0002.sql": null,
        "api/db/0001.sql": `${INIT}\r\n`,
        "api/db/0002.sql": `${DROP}\r\n`,
      },
      FOLDER,
    );
    expect(findings).toEqual([]);
  });

  describe("with an edited repeatable migration", () => {
    const V1 = "CREATE TABLE users (id int PRIMARY KEY, legacy text);";
    const VIEWS =
      "DROP VIEW IF EXISTS ancient;\nDROP VIEW IF EXISTS a;\nCREATE VIEW a AS SELECT 1;\nDROP VIEW IF EXISTS b;\nCREATE VIEW b AS SELECT 2;\nUPDATE users SET legacy = '';";
    const edit = async (before: string, after: string, dialect = "postgres") => {
      const { findings, full, notes } = await check(
        { "api/db/V1__init.sql": V1, "api/db/sub/R__views.sql": before },
        { "api/db/sub/R__views.sql": after },
        { ...FOLDER, dialect },
      );
      return { findings, full, note: notes[0] };
    };
    const EDITED = "migration-modified needs-action sub/R__views.sql";

    it("reports the drops that the edit adds, and none that production already ran", async () => {
      const { findings, full, note } = await edit(
        VIEWS,
        `${VIEWS}\n-- done\nDROP VIEW IF EXISTS c;\nALTER TABLE users DROP COLUMN legacy;`,
      );
      expect(findings).toEqual([
        "drop-object breaking sub/R__views.sql: c",
        "drop-column breaking sub/R__views.sql: users.legacy",
        EDITED,
      ]);
      expect(full[0]?.evidence[0]).toMatchObject({ path: "api/db/sub/R__views.sql", line: 8 });
      expect(full[2]?.message).toMatch(/so the deploy runs it again/);
      expect(note).toBe(
        'source "app": 0 new migration(s), 1 edited repeatable migration(s), 8 statement(s) read',
      );
    });

    it("reports a view that the file still drops and no longer creates", async () => {
      const { findings } = await edit(VIEWS, VIEWS.replace("CREATE VIEW b AS SELECT 2;", ""));
      expect(findings).toEqual(["drop-object breaking sub/R__views.sql: b", EDITED]);
    });

    it("gives only the edit for changed definitions, comments and layout", async () => {
      const after = VIEWS.replace("SELECT 1", "SELECT 3")
        .replaceAll("\n", "\n\n")
        .replace("DROP", "-- x\nDROP ");
      expect((await edit(VIEWS, after)).findings).toEqual([EDITED]);
    });

    it("knows a definition of the file that did not change", async () => {
      const create = "CREATE OR REPLACE VIEW a AS SELECT 1;";
      const { findings } = await edit(create, `DROP VIEW IF EXISTS a;\n${create}`);
      expect(findings).toEqual(["object-redefined needs-action sub/R__views.sql: a", EDITED]);
    });

    it("does not take a column that the file added before for a new one", async () => {
      const add = "ALTER TABLE users ADD nick text;";
      const { findings } = await edit(add, `${add}\nALTER TABLE users DROP COLUMN nick;`);
      expect(findings).toEqual(["drop-column breaking sub/R__views.sql: users.nick", EDITED]);
    });

    it("reads T-SQL statements without semicolons one by one", async () => {
      const before = "DROP TABLE old_a\nUPDATE users SET legacy = ''\n";
      const { findings } = await edit(before, `${before}DROP TABLE old_b\n`, "sqlserver");
      expect(findings).toEqual(["drop-table breaking sub/R__views.sql: old_b", EDITED]);
    });

    it("does not ask the preconditions command about rows that the file may have written itself", async () => {
      const insert = (last: number) => `DELETE FROM users;\nINSERT INTO users (id) VALUES (1), (${last});`;
      const { findings, notes } = await check(
        { "api/db/R__users.sql": insert(2) },
        { "api/db/R__users.sql": insert(3) },
        { ...FOLDER, preconditions: { run: "printf 'users\\t2\\n'" } },
      );
      expect(findings).toEqual([
        "insert-explicit-id needs-action R__users.sql: users",
        "migration-modified needs-action R__users.sql",
      ]);
      expect(notes).toHaveLength(1);
    });
  });

  it.each(["V3.1__note.sql", "V3_1__note.sql"])(
    "reads the minor version %s after its major one",
    async (minor) => {
      const { findings } = await check(
        { "api/db/V1__init.sql": INIT, "api/db/V2__view.sql": "CREATE VIEW names AS SELECT 1;" },
        {
          "api/db/V3__orders.sql": "CREATE TABLE orders (id int PRIMARY KEY);\nDROP VIEW names;",
          [`api/db/${minor}`]:
            "ALTER TABLE orders ADD COLUMN note text NOT NULL;\nCREATE VIEW names AS SELECT 2;",
        },
        FOLDER,
      );
      expect(findings).toEqual([
        "create-table safe V3__orders.sql: orders",
        "object-redefined needs-action V3__orders.sql: names",
        `add-required-column safe ${minor}: orders.note`,
      ]);
    },
  );
});
