// biome-ignore-all lint/suspicious/noTemplateCurlyInString: Compose interpolation syntax is the test input
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openRefTree } from "../../../src/git/ref-tree.js";
import { outboundLayer } from "../../../src/layers/outbound/outbound-layer.js";
import { createRepo } from "../../helpers/git-repo.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const compose = (value: string) =>
  `services:\n  api:\n    image: api\n    environment:\n      Shop__BaseUrl: ${value}\n`;

/** The findings when the deploy sets the URL of the shop to one value at the base and another in the revision. */
async function compare(base: string, revision: string): Promise<string[]> {
  const settings = '{\n  "Shop": { "BaseUrl": "https://dev.example.com" }\n}\n';
  const repo = createRepo([
    { files: { "appsettings.json": settings, "docker-compose.yml": compose(base) }, tag: "1.0.0" },
    { files: { "docker-compose.yml": compose(revision), "notes.txt": "2" }, tag: "2.0.0" },
  ]);
  const tempRoot = await mkdtemp(join(tmpdir(), "compat-outbound-written-"));
  cleanups.push(
    () => repo.cleanup(),
    () => rm(tempRoot, { recursive: true, force: true }),
  );
  const trees = await Promise.all([
    openRefTree({ repoDir: repo.dir, ref: "1.0.0", side: "base", tempRoot }),
    openRefTree({ repoDir: repo.dir, ref: "2.0.0", side: "revision", tempRoot }),
  ]);
  if (!trees[0].ok || !trees[1].ok) throw new Error("cannot open refs");
  const target = {
    name: "urls",
    files: ["appsettings.json"],
    pattern: '"BaseUrl"\\s*:\\s*"(?<host>https?://[^"]+)',
    keyFrom: "appsettings",
    service: "api",
  };
  const result = await outboundLayer.run({
    config: outboundLayer.configSchema.parse({ targets: [target] }),
    base: trees[0].value,
    revision: trees[1].value,
    repoDir: repo.dir,
    tempDir: tempRoot,
    env: process.env,
    log: () => {},
  });
  if (result.status !== "ran") throw new Error(`layer did not run: ${JSON.stringify(result)}`);
  return result.findings.map(
    (finding) => `${finding.class} ${finding.id} ${finding.subject}: ${finding.message}`,
  );
}

describe("a URL that the compose file writes out", () => {
  it("is another target when the revision writes another one", async () => {
    const found = await compare("https://api.example.com/v1", "https://user:secret@crm.example.net/v1?key=1");
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("needs-action outbound-added Shop:BaseUrl: outbound call through config key");
    expect(found[0]).toContain("set to crm.example.net/v1 at deploy via Shop__BaseUrl");
    expect(found[1]).toContain("safe outbound-removed Shop:BaseUrl");
    expect(found.join()).not.toMatch(/secret|key=1/);
  });

  it.each([
    ["written in another form", "https://api.example.com/v1", '"https://API.example.com/v1/"'],
    ["behind the same variable", "${SHOP_URL}", "${SHOP_URL:-https://api.example.com}"],
  ])("is the same target when it is %s", async (_, base, revision) => {
    expect(await compare(base, revision)).toEqual([]);
  });
});
