import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig, parseConfig } from "../../src/config/config.js";
import { LAYERS } from "../../src/layers/registry.js";
import { createStubLayer } from "../helpers/stub-layer.js";

const layers = [createStubLayer("stub"), createStubLayer("other")];
const dir = mkdtempSync(join(tmpdir(), "compat-config-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function writeConfig(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe("loadConfig", () => {
  it("reports a missing file", async () => {
    const path = join(dir, "missing.json");
    expect(await loadConfig(path, layers)).toEqual({ ok: false, error: `config file not found: ${path}` });
  });

  it("reports invalid JSON with the file name", async () => {
    const path = writeConfig("broken.json", "{ layers: ");
    const result = await loadConfig(path, layers);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(new RegExp(`^config ${path} is not valid JSON: `));
  });

  it("reads a config saved with a byte order mark", async () => {
    const path = writeConfig("bom.json", `\uFEFF${JSON.stringify({ layers: { stub: {} } })}`);
    expect((await loadConfig(path, layers)).ok).toBe(true);
  });

  it("returns enabled layers in registry order with their config", async () => {
    const path = writeConfig(
      "valid.json",
      JSON.stringify({ layers: { other: { level: "safe" }, stub: {} } }),
    );
    const result = await loadConfig(path, layers);
    if (!result.ok) throw new Error(result.error);
    expect(result.value.layers.map(({ layer, config }) => [layer.name, config])).toEqual([
      ["stub", {}],
      ["other", { level: "safe" }],
    ]);
  });
});

describe("parseConfig", () => {
  it("lists disabled and unconfigured layers in registry order", () => {
    const result = parseConfig({ layers: { other: { enabled: false } } }, layers, "c.json");
    if (!result.ok) throw new Error(result.error);
    expect(result.value.layers).toEqual([]);
    expect(result.value.inactive).toEqual([
      { layer: "stub", status: "not-configured" },
      { layer: "other", status: "disabled" },
    ]);
  });

  it("skips a layer with enabled false and strips the flag", () => {
    const result = parseConfig(
      { layers: { stub: { enabled: false }, other: { enabled: true } } },
      layers,
      "c.json",
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.value.layers.map(({ layer, config }) => [layer.name, config])).toEqual([["other", {}]]);
  });

  it("rejects an unknown top-level key", () => {
    expect(parseConfig({ layers: {}, extra: 1 }, layers, "c.json")).toEqual({
      ok: false,
      error: 'invalid config c.json: (root): Unrecognized key: "extra"',
    });
  });

  it("rejects an unknown layer", () => {
    expect(parseConfig({ layers: { graphql: {} } }, layers, "c.json")).toEqual({
      ok: false,
      error: 'invalid config c.json: layers: Unrecognized key: "graphql"',
    });
  });

  it("rejects a typo nested inside a layer", () => {
    expect(parseConfig({ layers: { stub: { nested: { value: 1, valeu: 2 } } } }, layers, "c.json")).toEqual({
      ok: false,
      error: 'invalid config c.json: layers.stub.nested: Unrecognized key: "valeu"',
    });
  });

  it("rejects a wrong type with its path", () => {
    expect(parseConfig({ layers: { stub: { level: 3 } } }, layers, "c.json")).toEqual({
      ok: false,
      error: "invalid config c.json: layers.stub.level: Invalid input: expected string, received number",
    });
  });

  it("requires the layers object", () => {
    const result = parseConfig({}, layers, "c.json");
    expect(result.ok).toBe(false);
  });
});

describe("parseConfig check defaults", () => {
  const parseCheck = (check: unknown) => parseConfig({ check, layers: { stub: {} } }, layers, "c.json");

  it("is empty when the config has no check", () => {
    const result = parseConfig({ layers: { stub: {} } }, layers, "c.json");
    expect(result.ok && result.value.check).toEqual({});
  });

  it("reads base, revision and failOn, each optional", () => {
    const full = {
      base: "github-deployment:prod",
      revision: "github-deployment:dev",
      failOn: "needs-action",
    };
    expect(parseCheck(full)).toMatchObject({ ok: true, value: { check: full } });
    expect(parseCheck({ base: "v1" })).toMatchObject({ ok: true, value: { check: { base: "v1" } } });
  });

  it.each([
    [{ bsae: "v1" }, 'check: Unrecognized key: "bsae"'],
    [{ failOn: "info" }, "check.failOn: Invalid option"],
    [{ base: "" }, "check.base: Too small"],
  ])("rejects %j", (check, message) => {
    const result = parseCheck(check);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(message);
  });
});

describe("parseConfig with a glob whose brace is never closed", () => {
  const BAD = "src/{a,b/**";
  const refs = { tags: "mobile-*" };
  it.each([
    ["seed", { sources: [{ name: "db", dialect: "postgres", files: [BAD] }] }, "sources.0.files.0"],
    [
      "sql-migrations",
      { sources: [{ name: "db", dialect: "postgres", kind: "folder", path: "drizzle", include: [BAD] }] },
      "sources.0.include.0",
    ],
    [
      "persisted-enums",
      { sources: BAD, enums: [{ kind: "named", name: "Status", storage: "string" }] },
      "sources",
    ],
    [
      "client-usage",
      {
        clients: [
          {
            name: "mobile",
            api: "api",
            refs,
            generatedClient: { kind: "typescript", path: "client.ts" },
            sources: [BAD],
          },
        ],
      },
      "clients.0.sources.0",
    ],
    [
      "error-codes",
      {
        codes: [{ name: "api", files: [BAD], pattern: '"(?<code>\\w+)"' }],
        clients: [{ name: "mobile", refs, files: ["api.ts"], pattern: '"(?<code>\\w+)"' }],
      },
      "codes.0.files.0",
    ],
    ["config", { sources: [{ kind: "compose", files: [BAD] }] }, "sources.0.files.0"],
    ["dependencies", { sources: [{ kind: "npm", files: [BAD] }] }, "sources.0.files.0"],
    ["dependencies", { watch: [{ name: "pkg-{a,b", class: "needs-action" }] }, "watch.0.name"],
    [
      "outbound",
      { targets: [{ name: "http", files: [BAD], pattern: "(?<host>https://[\\w.-]+)" }] },
      "targets.0.files.0",
    ],
    [
      "message-contracts",
      { sources: [{ name: "contracts", language: "csharp", files: BAD }] },
      "sources.0.files",
    ],
    ["behaviour", { test: { run: "npm test", results: { kind: "junit", path: BAD } } }, "test.results.path"],
  ])("rejects it in the %s layer when the config is parsed", (layer, config, path) => {
    const parsed = parseConfig({ layers: { [layer]: config } }, LAYERS, "compat.config.json");
    expect(parsed).toEqual({
      ok: false,
      error: expect.stringContaining(`layers.${layer}.${path}: is not a valid glob: a '{' is never closed`),
    });
  });

  it("accepts the same configs once the brace is closed", () => {
    const config = { sources: [{ name: "db", dialect: "postgres", files: ["src/{a,b}/**"] }] };
    expect(parseConfig({ layers: { seed: config } }, LAYERS, "compat.config.json").ok).toBe(true);
  });
});
