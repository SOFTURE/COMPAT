import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRefTree, type RefTree } from "../../src/git/ref-tree.js";
import { errorCodesLayer } from "../../src/layers/error-codes/error-codes-layer.js";
import type { Layer } from "../../src/layers/layer.js";
import { outboundLayer } from "../../src/layers/outbound/outbound-layer.js";
import { blankSourceComments } from "../../src/layers/source-comments.js";
import { createRepo, type TestRepo } from "../helpers/git-repo.js";

describe("blankSourceComments", () => {
  it.each([
    ["a.cs", 'x("a"); // y("b")\n/* z("c")\n */ w("d");'],
    ["a.cs", 'x(@"c:\\"); // y("b")'],
    ["a.ts", 'x("a"); // y("b")\nconst u = `https://${"a"}/x`; /* z */ w("d");'],
    ["a.mjs", 'x.replace(/\\/*$/, ""); // y("b")\nw("https://a.test/b");'],
  ])("keeps the code and the lines of %s: %s", (path, text) => {
    const blanked = blankSourceComments(text, path);
    expect(blanked).toHaveLength(text.length);
    expect(blanked.split("\n")).toHaveLength(text.split("\n").length);
    expect(blanked).not.toMatch(/y\("b"\)|z/);
    for (const kept of text.replace(/\/\/ y.*|\/\* z[\s\S]*?\*\//g, "").split(/\s+/))
      expect(blanked).toContain(kept);
  });

  it.each([
    ["a comment for the documentation of C#", "a.cs", '/// <response code="Shop.Full">x</response>'],
    ["a file of another language", "a.py", 'x = 1 // 2 /* "b" */'],
    ["a file without an extension", "Dockerfile", "RUN x // y"],
    ["a file whose literals are not closed", "a.tsx", "<p>Don't</p>; // y(1)"],
    ["a comment that is never closed", "a.cs", 'x("a"); /* y("b");'],
  ])("leaves %s as it is", (_, path, text) => {
    expect(blankSourceComments(text, path)).toBe(text);
  });
});

describe("a target or a code in a comment", () => {
  let repo: TestRepo;
  let tempRoot: string;
  let trees: { base: RefTree; revision: RefTree };

  const CALLS =
    'http.Get("https://a.test/v1/x");\nhttp.Get("https://b.test/v1/geo");\nhttp.Get("https://c.test/v1/y");';
  const ERRORS = 'new Error("Shop.Full", "");\nnew Error("Shop.Gone", "");';

  beforeAll(async () => {
    repo = createRepo([
      {
        files: {
          "src/Calls.cs": CALLS.replace(/^(.*b\.test)/m, "// $1"),
          "src/Errors.cs": ERRORS.replace(/^(.*Gone)/m, "// $1"),
          "web/errors.ts": 'export const texts = {\n  "Shop.Full": "Full",\n  // "Shop.Gone": "Gone",\n};',
        },
        tag: "v1",
      },
      {
        files: { "src/Calls.cs": CALLS.replace(/^(.*c\.test)/m, "// $1"), "src/Errors.cs": ERRORS },
        tag: "v2",
      },
    ]);
    tempRoot = await mkdtemp(join(tmpdir(), "compat-source-comments-"));
    const base = await openRefTree({ repoDir: repo.dir, ref: "v1", side: "base", tempRoot });
    const revision = await openRefTree({ repoDir: repo.dir, ref: "v2", side: "revision", tempRoot });
    if (!base.ok || !revision.ok) throw new Error("cannot open refs");
    trees = { base: base.value, revision: revision.value };
  });

  afterAll(async () => {
    repo.cleanup();
    await rm(tempRoot, { recursive: true, force: true });
  });

  const run = async (layer: Layer, config: unknown) => {
    const result = await layer.run({
      ...trees,
      config: layer.configSchema.parse(config),
      repoDir: repo.dir,
      tempDir: tempRoot,
      env: process.env,
      log: () => {},
    });
    return result.status === "ran"
      ? result.findings.map((finding) => `${finding.id} ${finding.subject}`)
      : [];
  };

  it("is no outbound call", async () => {
    const pattern = '"(?<host>https://[\\w.-]+)(?<path>/[^"]*)"';
    expect(await run(outboundLayer, { targets: [{ name: "http", files: ["src/*.cs"], pattern }] })).toEqual([
      "outbound-added b.test/v1/geo",
      "outbound-removed c.test/v1/y",
    ]);
  });

  it("is neither a code of the server nor a translation of the client", async () => {
    const config = {
      codes: [{ name: "api", files: ["src/*.cs"], pattern: 'new Error\\("(?<code>[\\w.]+)"' }],
      clients: [{ name: "web", refs: ["v1"], files: ["web/errors.ts"], pattern: '"(?<code>[\\w.]+)":' }],
    };
    expect(await run(errorCodesLayer, config)).toEqual([
      "error-code-added Shop.Gone",
      "error-code-unknown-to-client Shop.Gone",
    ]);
  });
});
