import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRefTree, type RefTree } from "../../../src/git/ref-tree.js";
import { persistedEnumsLayer } from "../../../src/layers/persisted-enums/persisted-enums-layer.js";
import type { LayerResult } from "../../../src/model/finding.js";
import { createRepo, type TestRepo } from "../../helpers/git-repo.js";

let repo: TestRepo;
let tempRoot: string;
let base: RefTree;
let revision: RefTree;

const dbContext = (...enums: string[]) =>
  ["class AppDbContext {", ...enums.map((name) => `  void A() { ConfigureEnum<${name}>(); }`), "}"].join(
    "\n",
  );

beforeAll(async () => {
  repo = createRepo([
    {
      files: {
        "src/AppDbContext.cs": dbContext("Domain.Color", "Size?"),
        "src/Color.cs": "public enum Color { Red, Green }",
        "src/Size.cs": "public enum Size { Small = 1, Large = 2 }",
        "src/Legacy.cs": "public enum Legacy { Old }",
        "src/Dup/A.cs": "enum Twin { One }",
        "src/Dup/B.cs": "enum Twin { One }",
        "web/status.ts": 'export enum Status { Draft = "draft" }',
        "web/readme.md": "enum Fake { X }",
        "web/kept.ts": "export enum Kept { A }",
        "more/Domain/Kind.cs": "enum Kind { A, Gone }",
        "more/Old/Moved.cs": "enum Moved { A, Gone }",
        "more/Lost.cs": "public enum Lost { A, Gone }",
        "names/CafeDbContext.cs": dbContext("Domain.CaféState?"),
        "names/State.cs": "public enum CaféState { Open, Gone }",
        "names/Lost.cs": "public enum CaféMode { A, Gone }",
      },
      tag: "v1",
    },
    {
      files: {
        "src/AppDbContext.cs": dbContext("Domain.Color", "Size?", "Shape"),
        "src/Color.cs": "public enum Color {\n  Red,\n  Green,\n  Blue\n}",
        "src/Size.cs": "public enum Size { Small = 1, Large = 3 }",
        "src/Shape.cs": "public enum Shape { Circle }",
        "src/Legacy.cs": null,
        "src/Dup/B.cs": "enum Twin { One, Two }",
        "web/status.ts": 'export enum Status { Draft = "draft", Live = "live" }',
        "more/Domain/Kind.cs": "enum Kind\n{\n#if LEGACY\n    Gone,\n#endif\n    A,\n}",
        "more/Ui/Kind.cs": "enum Kind { A }",
        "web/kept.ts": "export enum Kept { A, B }",
        "web/old.ts": "/*\nexport enum Kept { A }\nexport enum Gone { A }\n*/\nexport enum Other { A }",
        "more/Old/Moved.cs": null,
        "more/New/Moved.cs": "enum Moved { A }",
        // Invalid C#: the unclosed raw string swallows the rest of the file for the scanner.
        "more/Lost.cs": 'var s = """ never closed;\npublic enum Lost { A }',
        "names/State.cs": "public enum CaféState { Open }",
        "names/Lost.cs": 'var s = """ never closed;\npublic enum CaféMode { A }',
      },
      tag: "v2",
    },
  ]);
  tempRoot = await mkdtemp(join(tmpdir(), "compat-enums-layer-"));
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

const discover = {
  kind: "discover",
  files: "src/*DbContext.cs",
  pattern: "ConfigureEnum<([\\w.?]+)>",
  storage: "string",
};

function run(config: Record<string, unknown>): Promise<LayerResult> {
  return persistedEnumsLayer.run({
    config: { sources: ["src/**/*.cs", "web/**"], ...config },
    base,
    revision,
    repoDir: repo.dir,
    tempDir: tempRoot,
    env: process.env,
    log: () => {},
  });
}

const brief = (result: LayerResult) =>
  "findings" in result ? result.findings.map((finding) => [finding.id, finding.class, finding.subject]) : [];

describe("persisted-enums layer", () => {
  it("discovers enums from the DbContext and classifies their changes", async () => {
    const result = await run({ enums: [discover] });
    expect(result.status).toBe("ran");
    expect(brief(result)).toEqual([
      ["enum-member-added", "rollback-risk", "Color.Blue"],
      ["enum-added", "safe", "Shape"],
    ]);
    expect("notes" in result && result.notes).toEqual([
      "3 persisted enum(s) checked",
      'enum "Shape" is discovered only at the revision ref (src/AppDbContext.cs:4)',
      "1 file(s) matched by sources are neither C# nor TypeScript and were skipped",
    ]);
  });

  it("checks an enum with letters beyond ASCII, discovered or named", async () => {
    const byPattern = { ...discover, files: "names/*DbContext.cs", pattern: "ConfigureEnum<([^>]+)>" };
    const byName = { kind: "named", name: "CaféState", storage: "string" };
    for (const entry of [byPattern, byName]) {
      const result = await run({ sources: "names/*.cs", enums: [entry] });
      expect(brief(result)).toEqual([["enum-member-removed", "breaking", "CaféState.Gone"]]);
    }
  });

  it("fails an enum with letters beyond ASCII whose declaration the scanner lost", async () => {
    const enums = [{ kind: "named", name: "CaféMode", storage: "string" }];
    const result = await run({ sources: "names/*.cs", enums });
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).toContain('\\"enum CaféMode\\" at line 2 was not recognised');
  });

  it("gives the member line and the discovery site as evidence", async () => {
    const result = await run({ enums: [discover] });
    const finding = "findings" in result ? result.findings[0] : undefined;
    expect(finding?.evidence).toEqual([
      { side: "revision", ref: "v2", commit: revision.commit, path: "src/Color.cs", line: 4 },
      { side: "revision", ref: "v2", commit: revision.commit, path: "src/AppDbContext.cs", line: 2 },
    ]);
  });

  it("lets a named entry override the storage of a discovered enum", async () => {
    const result = await run({ enums: [discover, { kind: "named", name: "Size", storage: "int" }] });
    expect(brief(result)).toEqual([
      ["enum-member-added", "rollback-risk", "Color.Blue"],
      ["enum-added", "safe", "Shape"],
      ["enum-member-renumbered", "breaking", "Size.Large"],
    ]);
  });

  describe("exposed enums (issue #15)", () => {
    const exposed = [{ api: "b2c", fields: ["NotificationDto.type"] }];

    it("adds enum-member-exposed-added next to enum-member-added, with the same evidence", async () => {
      const result = await run({
        enums: [discover, { kind: "named", name: "Color", storage: "string", exposed }],
      });
      expect(brief(result)).toEqual([
        ["enum-member-added", "rollback-risk", "Color.Blue"],
        ["enum-member-exposed-added", "needs-action", "Color.Blue"],
        ["enum-added", "safe", "Shape"],
      ]);
      const findings = "findings" in result ? result.findings : [];
      expect(findings[1]).toEqual({
        layer: "persisted-enums",
        scope: "Color",
        id: "enum-member-exposed-added",
        subject: "Color.Blue",
        class: "needs-action",
        message:
          'old clients receive the unknown value "Blue" in NotificationDto.type (API "b2c"); check that they tolerate it',
        evidence: findings[0]?.evidence,
        exposure: exposed,
        enumValues: ["Blue", "Green", "Red"],
      });
    });

    it("names the string value of a TypeScript member and every exposing API", async () => {
      const result = await run({
        enums: [
          {
            kind: "named",
            name: "Status",
            storage: "string",
            exposed: [...exposed, { api: "admin", fields: ["StatusDto.status", "Row.state"] }],
          },
        ],
      });
      const finding = "findings" in result ? result.findings[1] : undefined;
      expect(finding?.message).toBe(
        'old clients receive the unknown value "live" in NotificationDto.type (API "b2c"); StatusDto.status, Row.state (API "admin"); check that they tolerate it',
      );
      expect(finding?.enumValues).toEqual(["Draft", "Live", "draft", "live"]);
    });

    it("reports nothing extra for removed or renumbered members", async () => {
      const result = await run({ enums: [{ kind: "named", name: "Size", storage: "int", exposed }] });
      expect(brief(result)).toEqual([["enum-member-renumbered", "breaking", "Size.Large"]]);
    });

    it("accepts the exposed finding on its own", async () => {
      const result = await run({
        enums: [{ kind: "named", name: "Status", storage: "string", exposed }],
        accept: [
          { id: "enum-member-exposed-added", enum: "Status", member: "Live", reason: "clients ignore it" },
        ],
      });
      const findings = "findings" in result ? result.findings : [];
      expect(findings.map((finding) => [finding.id, finding.accepted?.reason])).toEqual([
        ["enum-member-added", undefined],
        ["enum-member-exposed-added", "clients ignore it"],
      ]);
    });
  });

  it("compares TypeScript string enums by value", async () => {
    const result = await run({ enums: [{ kind: "named", name: "Status", storage: "string" }] });
    expect(brief(result)).toEqual([["enum-member-added", "rollback-risk", "Status.Live"]]);
  });

  it("reports an enum removed from the sources as needs-action", async () => {
    const result = await run({ enums: [{ kind: "named", name: "Legacy", storage: "int" }] });
    expect(brief(result)).toEqual([["enum-removed", "needs-action", "Legacy"]]);
  });

  it("fails an enum declared in several files, keeps the other findings, and resolves it with file", async () => {
    const twin = { kind: "named", name: "Twin", storage: "int" };
    const result = await run({ enums: [twin, { kind: "named", name: "Status", storage: "string" }] });
    expect(result).toMatchObject({
      status: "failed",
      error:
        'enum "Twin": declared more than once at v1 (src/Dup/A.cs, src/Dup/B.cs); set "file" on a named entry',
    });
    expect(brief(result)).toEqual([["enum-member-added", "rollback-risk", "Status.Live"]]);

    const pinned = await run({ enums: [{ ...twin, file: "src/Dup/B.cs" }] });
    expect(brief(pinned)).toEqual([["enum-member-added", "rollback-risk", "Twin.Two"]]);
  });

  it("fails an enum declared at neither ref", async () => {
    const result = await run({ enums: [{ kind: "named", name: "Missing", storage: "string" }] });
    expect(result).toMatchObject({
      status: "failed",
      error: 'enum "Missing": not declared in the sources at either ref',
    });
  });

  it("fails an enum discovered with two storages unless a named entry settles it", async () => {
    const conflicting = [discover, { ...discover, storage: "int" }];
    const result = await run({ enums: conflicting });
    expect(result.status).toBe("failed");
    expect("error" in result && result.error).toContain('enum "Color": discovered with conflicting storage');
    const settled = await run({
      enums: [
        ...conflicting,
        { kind: "named", name: "Color", storage: "string" },
        { kind: "named", name: "Size", storage: "string" },
        { kind: "named", name: "Shape", storage: "string" },
      ],
    });
    expect(settled.status).toBe("ran");
  });

  it("applies accept entries with and without a member and reports unused ones", async () => {
    const result = await run({
      enums: [discover],
      accept: [
        {
          id: "enum-member-added",
          enum: "Color",
          member: "Blue",
          reason: "the base build never lists colors",
        },
        { id: "enum-added", enum: "Shape", reason: "new table" },
        { id: "enum-member-removed", enum: "Color", member: "Red", reason: "stale" },
      ],
    });
    expect("findings" in result && result.findings.map((finding) => finding.accepted?.reason)).toEqual([
      "the base build never lists colors",
      "new table",
    ]);
    expect("notes" in result && result.notes.slice(-3)).toEqual([
      "accept entry enum-member-added on Color.Blue accepted 1 finding(s)",
      "accept entry enum-added on Shape accepted 1 finding(s)",
      "accept entry enum-member-removed on Color.Red matched nothing; remove it if the change is gone",
    ]);
  });

  it("does not let an accept entry without a member hide a member finding", async () => {
    const result = await run({
      enums: [discover],
      accept: [{ id: "enum-member-added", enum: "Color", reason: "too broad" }],
    });
    expect("findings" in result && result.findings[0]?.accepted).toBeUndefined();
  });

  describe("never reads a declaration it could not parse as absent (impl review F1, F2, F4, F5, F6)", () => {
    const named = (name: string, extra: object = {}) => ({
      kind: "named",
      name,
      storage: "string",
      ...extra,
    });

    it("fails a target whose declaration has conditional members, even when another file declares the name", async () => {
      const result = await run({ sources: "more/**/*.cs", enums: [named("Kind")] });
      expect(result.status).toBe("failed");
      expect("error" in result && result.error).toBe(
        'enum "Kind": cannot be read at v2: more/Domain/Kind.cs: enum "Kind" at line 1 has a #if at line 3; conditional members cannot be compared (also declared in more/Ui/Kind.cs; set "file" if that is the one)',
      );
    });

    it("compares the other declaration once it is pinned with file", async () => {
      const result = await run({
        sources: "more/**/*.cs",
        enums: [named("Kind", { file: "more/Ui/Kind.cs" })],
      });
      expect(result.status).toBe("ran");
      // The pinned file is new in the revision, so the base declaration is found by name.
      expect(brief(result)).toEqual([["enum-member-removed", "breaking", "Kind.Gone"]]);
    });

    it("fails a target whose declaration the scanner lost instead of reporting it removed", async () => {
      const result = await run({ sources: "more/**/*.cs", enums: [named("Lost")] });
      expect(result).toMatchObject({
        status: "failed",
        error:
          'enum "Lost": cannot be read at v2: more/Lost.cs: "enum Lost" at line 2 was not recognised by the parser',
      });
    });

    it("ignores a commented-out declaration only while the enum is declared elsewhere", async () => {
      const kept = await run({ sources: "web/*.ts", enums: [named("Kept")] });
      expect(brief(kept)).toEqual([["enum-member-added", "rollback-risk", "Kept.B"]]);
      const gone = await run({ sources: "web/*.ts", enums: [named("Gone")] });
      expect(gone).toMatchObject({
        status: "failed",
        error:
          'enum "Gone": cannot be read at v2: web/old.ts: "enum Gone" at line 3 was not recognised by the parser',
      });
    });

    it("follows a pinned file that moved between the refs", async () => {
      const result = await run({
        sources: "more/**/*.cs",
        enums: [named("Moved", { file: "more/New/Moved.cs" })],
      });
      expect(brief(result)).toEqual([["enum-member-removed", "breaking", "Moved.Gone"]]);
    });

    it("fails when discovery finds names but sources declare none of them", async () => {
      const result = await run({ sources: "Src/**/*.cs", enums: [discover] });
      expect(result.status).toBe("failed");
      expect("error" in result && result.error).toBe(
        'discovery found Color, Shape, Size but none is declared in the sources at either ref; check "sources"',
      );
    });
  });
});

describe("persisted-enums layer with an enum that moved into the sources", () => {
  const BEFORE = "public enum Status { A, B, C }";
  const AFTER = "public enum Status { A, C }";

  async function check(
    before: Record<string, string | Buffer>,
    after: Record<string, string | null>,
    file?: string,
  ) {
    const other = createRepo([
      { files: before, tag: "v1" },
      { files: { "src/Domain/Status.cs": AFTER, ...after }, tag: "v2" },
    ]);
    try {
      const opened = await Promise.all([
        openRefTree({ repoDir: other.dir, ref: "v1", side: "base", tempRoot }),
        openRefTree({ repoDir: other.dir, ref: "v2", side: "revision", tempRoot }),
      ]);
      if (!opened[0].ok || !opened[1].ok) throw new Error("cannot open refs");
      const result = await persistedEnumsLayer.run({
        config: {
          sources: "src/**/*.cs",
          enums: [{ kind: "named", name: "Status", storage: "string", ...(file ? { file } : {}) }],
        },
        base: opened[0].value,
        revision: opened[1].value,
        repoDir: other.dir,
        tempDir: tempRoot,
        env: process.env,
        log: () => {},
      });
      return {
        findings: brief(result),
        messages: "findings" in result ? result.findings.map(({ message }) => message) : [],
        notes: "notes" in result ? result.notes : [],
        error: result.status === "failed" ? result.error : undefined,
      };
    } finally {
      other.cleanup();
    }
  }

  it("compares it with the base file that is gone", async () => {
    const { findings } = await check({ "Domain/Status.cs": BEFORE }, { "Domain/Status.cs": null });
    expect(findings).toEqual([["enum-member-removed", "breaking", "Status.B"]]);
  });

  it("does not compare it with another enum of the same name that stays", async () => {
    const { findings } = await check({ "client/Status.cs": BEFORE }, {});
    expect(findings).toEqual([["enum-added", "safe", "Status"]]);
  });

  it("prefers the file of the same name, and says when it cannot choose", async () => {
    const before = { "Domain/Status.cs": BEFORE, "Dto/Dtos.cs": AFTER };
    const chosen = await check(before, { "Domain/Status.cs": null, "Dto/Dtos.cs": null });
    expect(chosen.findings).toEqual([["enum-member-removed", "breaking", "Status.B"]]);
    const unclear = { "A/Enums.cs": BEFORE, "B/Enums.cs": AFTER };
    const { findings, notes } = await check(unclear, { "A/Enums.cs": null, "B/Enums.cs": null });
    expect(findings).toEqual([["enum-added", "safe", "Status"]]);
    expect(notes).toContain(
      'enum "Status" is declared at the base outside "sources" (A/Enums.cs, B/Enums.cs); its members are not compared',
    );
  });

  it("compares a UTF-16 file, which git takes for a binary one", async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(BEFORE, "utf16le")]);
    const { findings } = await check({ "src/Domain/Status.cs": utf16 }, {});
    expect(findings).toEqual([["enum-member-removed", "breaking", "Status.B"]]);
  });

  describe("while another enum of the name stays, with a pinned file", () => {
    const PINNED = "src/Domain/Status.cs";
    const TWIN = { "src/Contracts/Status.cs": "public enum Status { A, X }" };
    const REMOVED_B = [["enum-member-removed", "breaking", "Status.B"]];

    it("reports a new enum as added", async () => {
      const { findings, messages } = await check(TWIN, {}, PINNED);
      expect(findings).toEqual([["enum-added", "safe", "Status"]]);
      expect(messages[0]).toBe(
        "the enum is new in the revision; no row of the base build holds it; not compared with the enum of the same name in src/Contracts/Status.cs",
      );
    });

    it.each(["src/Domain/Status.cs", "src/Old/Status.cs"])(
      "compares an enum that moved, pinned to %s",
      async (file) => {
        const { findings } = await check(
          { ...TWIN, "src/Old/Status.cs": BEFORE },
          { "src/Old/Status.cs": null },
          file,
        );
        expect(findings).toEqual(REMOVED_B);
      },
    );

    it("compares an enum that moved into the sources", async () => {
      const { findings } = await check(
        { ...TWIN, "Domain/Status.cs": BEFORE },
        { "Domain/Status.cs": null },
        PINNED,
      );
      expect(findings).toEqual(REMOVED_B);
    });

    it("reports a deleted enum as removed", async () => {
      const { findings } = await check(
        { ...TWIN, "src/Domain/Status.cs": BEFORE },
        { "src/Domain/Status.cs": null },
        PINNED,
      );
      expect(findings).toEqual([["enum-removed", "needs-action", "Status"]]);
    });

    it("follows the file whose path ends alike when both enums moved", async () => {
      const before = {
        "src/lib/Contracts/Status.cs": "enum Status { Z }",
        "src/lib/Domain/Status.cs": BEFORE,
      };
      const after = {
        "src/lib/Contracts/Status.cs": null,
        "src/lib/Domain/Status.cs": null,
        "src/Contracts/Status.cs": "enum Status { Z }",
      };
      expect((await check(before, after, PINNED)).findings).toEqual(REMOVED_B);
    });

    it("says what to do when the pinned file does not decide", async () => {
      const before = { "src/A/Enums.cs": BEFORE, "src/B/Enums.cs": AFTER };
      const { error } = await check(before, { "src/A/Enums.cs": null, "src/B/Enums.cs": null }, PINNED);
      expect(error).toBe(
        'enum "Status": declared more than once at v1 (src/A/Enums.cs, src/B/Enums.cs); "file" (src/Domain/Status.cs) does not say which one is meant; leave the others out of "sources"',
      );
    });

    it("still finds the enum by name when the pinned file declares it at neither ref", async () => {
      const { findings } = await check({ [PINNED]: BEFORE }, {}, "src/Gone/Status.cs");
      expect(findings).toEqual(REMOVED_B);
    });
  });
});
