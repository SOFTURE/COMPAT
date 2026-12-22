import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRefTree, type RefTree } from "../../../src/git/ref-tree.js";
import { seedLayer } from "../../../src/layers/seed/seed-layer.js";
import { createRepo, type TestRepo } from "../../helpers/git-repo.js";

let repo: TestRepo;
let tempRoot: string;
let base: RefTree;
let revision: RefTree;

beforeAll(async () => {
  repo = createRepo([
    {
      files: {
        "db/seed.sql": "INSERT INTO t (id, a) VALUES (1, 'x') ON CONFLICT (id) DO NOTHING;",
        "db/old.sql": "INSERT INTO o (id) VALUES (1) ON CONFLICT DO NOTHING;",
      },
      tag: "v1",
    },
    {
      files: {
        "db/seed.sql":
          "INSERT INTO t (id, a) VALUES (1, 'x'), (2, 'y') ON CONFLICT (id) DO NOTHING;\nUPDATE t SET a = 'z';",
        "db/old.sql": null,
      },
      tag: "v2",
    },
  ]);
  tempRoot = await mkdtemp(join(tmpdir(), "compat-seed-layer-"));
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
  seedLayer.run({
    config: seedLayer.configSchema.parse(config),
    base,
    revision,
    repoDir: repo.dir,
    tempDir: tempRoot,
    env: process.env,
    log: () => {},
  });

describe("seed layer", () => {
  it("reports findings, removed files, notes and accepted findings per source", async () => {
    const result = await run({
      sources: [
        {
          name: "db",
          dialect: "postgres",
          files: ["db/*.sql"],
          accept: [
            { id: "update-data", object: "T", reason: "one-off fix" },
            { id: "truncate", reason: "unused" },
          ],
        },
      ],
    });
    expect(result.status).toBe("ran");
    if (result.status === "skipped") return;
    expect(
      result.findings.map((finding) => [
        finding.scope,
        finding.id,
        finding.class,
        finding.subject,
        finding.accepted,
      ]),
    ).toEqual([
      ["db", "seed-file-removed", "safe", "db/old.sql: db/old.sql", undefined],
      ["db", "update-data", "needs-action", "db/seed.sql: t", { reason: "one-off fix" }],
      ["db", "row-added", "safe", "db/seed.sql: t", undefined],
      ["db", "row-removed", "safe", "db/old.sql: o", undefined],
    ]);
    expect(result.findings[0]?.evidence).toEqual([
      { side: "base", ref: "v1", commit: base.commit, path: "db/old.sql" },
    ]);
    expect(result.notes).toEqual([
      'source "db": 1 file(s), 2 write statement(s), 2 row(s) read at the revision',
      'source "db": accept entry update-data on T accepted 1 finding(s)',
      'source "db": accept entry truncate matched nothing; remove it if the change is gone',
    ]);
  });

  it("fails a source whose files match nothing at the revision and keeps the others' findings", async () => {
    const result = await run({
      sources: [
        { name: "db", dialect: "postgres", files: ["db/seed.sql"] },
        { name: "typo", dialect: "postgres", files: ["db/seeds.sql"] },
      ],
    });
    expect(result.status).toBe("failed");
    if (result.status !== "failed") return;
    expect(result.error).toBe('source "typo": no seed file matches db/seeds.sql at revision v2');
    expect(result.findings.map((finding) => finding.id)).toEqual(["update-data", "row-added"]);
  });
});

describe("seed layer without a seed file at the base path", () => {
  const upsert = (body: string) =>
    `INSERT INTO t (id, a) VALUES (1, '${body}') ON CONFLICT (id) DO UPDATE SET a = EXCLUDED.a;`;
  const MISSING =
    'source "db": the base holds no file of this source, so a file that was not moved counts as new';

  const check = async (before: Record<string, string>, after: Record<string, string | null>) => {
    const moved = createRepo([
      { files: { "README.md": "app", ...before }, tag: "v1" },
      { files: after, tag: "v2" },
    ]);
    try {
      const opened = await Promise.all([
        openRefTree({ repoDir: moved.dir, ref: "v1", side: "base", tempRoot }),
        openRefTree({ repoDir: moved.dir, ref: "v2", side: "revision", tempRoot }),
      ]);
      if (!opened[0].ok || !opened[1].ok) throw new Error("cannot open refs");
      const result = await seedLayer.run({
        config: seedLayer.configSchema.parse({
          sources: [{ name: "db", dialect: "postgres", files: ["database/**/*.sql"] }],
        }),
        base: opened[0].value,
        revision: opened[1].value,
        repoDir: moved.dir,
        tempDir: tempRoot,
        env: process.env,
        log: () => {},
      });
      if (result.status !== "ran") throw new Error(`layer status ${result.status}`);
      const findings = result.findings.map(
        ({ id, class: level, evidence }) => `${id} ${level} ${evidence[0]?.side} ${evidence[0]?.path}`,
      );
      return { findings, notes: result.notes.slice(1) };
    } finally {
      moved.cleanup();
    }
  };

  it("compares a moved file with the base file of the same name", async () => {
    const { findings, notes } = await check(
      {
        "db/a/seed.sql": upsert("x"),
        "db/b/seed.sql": "INSERT INTO u (id) VALUES (1) ON CONFLICT DO NOTHING;",
      },
      {
        "db/a/seed.sql": null,
        "db/b/seed.sql": null,
        "database/a/seed.sql": upsert("y"),
        "database/b/seed.sql": "SELECT 1;",
      },
    );
    expect(findings).toEqual([
      "row-changed needs-action revision database/a/seed.sql",
      "row-removed safe base db/b/seed.sql",
    ]);
    expect(notes).toEqual([
      MISSING,
      'source "db": database/a/seed.sql is compared with db/a/seed.sql of the base',
      'source "db": database/b/seed.sql is compared with db/b/seed.sql of the base',
    ]);
  });

  it.each([
    ["that the revision still has", { "db/seed.sql": upsert("x") }, {}],
    [
      "when two would do",
      { "db/seed.sql": upsert("x"), "old/seed.sql": upsert("z") },
      { "db/seed.sql": null, "old/seed.sql": null },
    ],
  ])("does not compare it with a file %s", async (_, before, gone) => {
    const { findings, notes } = await check(before, { ...gone, "database/seed.sql": upsert("y") });
    expect(findings).toEqual(["row-added safe revision database/seed.sql"]);
    expect(notes).toEqual([MISSING]);
  });
});
