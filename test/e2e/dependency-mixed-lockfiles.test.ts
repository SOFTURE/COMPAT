import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main } from "../../src/main.js";
import { createRepo, type TestRepo, writeRepoFile } from "../helpers/git-repo.js";
import { createIo } from "../helpers/stub-layer.js";

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const manifest = (name: string, axios: string) => json({ name, dependencies: { axios } });

const PACKAGE_LOCK = json({
  name: "web",
  lockfileVersion: 3,
  packages: {
    "": { name: "web", dependencies: { axios: "^0.27.0" } },
    "node_modules/axios": { version: "0.27.2" },
  },
});

const project = (npgsql: string) =>
  `<Project>\n  <ItemGroup>\n    <PackageReference Include="Npgsql" Version="${npgsql}" />\n  </ItemGroup>\n</Project>\n`;

const NUGET_LOCK = json({
  version: 1,
  dependencies: { "net8.0": { Npgsql: { type: "Direct", requested: "[8.0.3, )", resolved: "8.0.3" } } },
});

/** Apps of one workspace with one lockfile, each with its own version. */
function workspaceFiles(versions: Record<string, string>): Record<string, string> {
  const apps = Object.entries(versions);
  const packages = Object.fromEntries(
    apps.flatMap(([app, version]) => [
      [`apps/${app}`, { name: app, dependencies: { axios: "*" } }],
      [`apps/${app}/node_modules/axios`, { version }],
    ]),
  );
  return {
    "package-lock.json": json({
      lockfileVersion: 3,
      packages: { "": { workspaces: ["apps/*"] }, ...packages },
    }),
    ...Object.fromEntries(apps.map(([app]) => [`apps/${app}/package.json`, manifest(app, "*")])),
  };
}

let repo: TestRepo;
let workspaces: TestRepo;

beforeAll(() => {
  repo = createRepo([
    {
      files: {
        "web/package.json": manifest("web", "^0.27.0"),
        "web/package-lock.json": PACKAGE_LOCK,
        "mobile/package.json": manifest("mobile", "^0.27.0"),
        "src/Api/Api.csproj": project("8.0.3"),
        "src/Api/packages.lock.json": NUGET_LOCK,
        "src/Worker/Worker.csproj": project("8.0.3"),
      },
      tag: "1.0.0",
    },
    {
      files: {
        "mobile/package.json": manifest("mobile", "^1.6.0"),
        "src/Worker/Worker.csproj": project("9.0.2"),
      },
      tag: "1.1.0",
    },
    {
      // Only `web` and `Api` change against 1.0.0, and neither updates its lockfile.
      files: {
        "mobile/package.json": manifest("mobile", "^0.27.0"),
        "src/Worker/Worker.csproj": project("8.0.3"),
        "web/package.json": manifest("web", "^1.6.0"),
        "src/Api/Api.csproj": project("9.0.2"),
      },
      tag: "1.2.0",
    },
    {
      // Against 1.1.0 the projects that still held the older versions, and their lockfiles, are deleted.
      files: {
        "mobile/package.json": manifest("mobile", "^1.6.0"),
        "src/Worker/Worker.csproj": project("9.0.2"),
        "web/package.json": null,
        "web/package-lock.json": null,
        "src/Api/Api.csproj": null,
        "src/Api/packages.lock.json": null,
      },
      tag: "1.3.0",
    },
  ]);
  workspaces = createRepo([
    { files: workspaceFiles({ shop: "0.27.2", admin: "1.6.0", tools: "0.27.2" }), tag: "1.0.0" },
    { files: workspaceFiles({ shop: "1.6.0", admin: "1.6.0", tools: "0.27.2" }), tag: "1.1.0" },
  ]);
  writeRepoFile(workspaces, "compat.json", json({ layers: { dependencies: {} } }));
  writeRepoFile(repo, "compat.json", json({ layers: { dependencies: {} } }));
});
afterAll(() => {
  repo.cleanup();
  workspaces.cleanup();
});

async function check(base: string, revision: string, { dir } = repo): Promise<string[]> {
  const run = createIo(dir);
  const args = ["check", "--base", base, "--revision", revision, "--config", "compat.json"];
  await main([...args, "--format", "json"], run.io);
  const report = JSON.parse(run.stdout()) as {
    layers: {
      status: string;
      findings: { subject: string; id: string; class: string; message: string }[];
    }[];
  };
  const [layer] = report.layers;
  expect(layer?.status).toBe("ran");
  return layer?.findings.map((f) => `${f.subject} ${f.id} ${f.class}: ${f.message}`) ?? [];
}

describe("dependencies layer with a lockfile in one project only", () => {
  it("reports an upgrade in a project without a lockfile when another project locks the same package", async () => {
    expect(await check("1.0.0", "1.1.0")).toEqual([
      "axios dependency-upgraded needs-action: 0.27.2, ^0.27.0 → 0.27.2, ^1.6.0: major upgrade; resolved from lockfile",
      "Npgsql dependency-upgraded needs-action: 8.0.3 → 8.0.3, 9.0.2: major upgrade; resolved from lockfile",
    ]);
  });

  it("reports an upgrade whose own lockfile was not updated", async () => {
    expect(await check("1.0.0", "1.2.0")).toEqual([
      "axios dependency-upgraded needs-action: 0.27.2, ^0.27.0 → 0.27.2, ^0.27.0, ^1.6.0: major upgrade; resolved from lockfile",
      "Npgsql dependency-upgraded needs-action: 8.0.3 → 8.0.3, 9.0.2: major upgrade; resolved from lockfile",
    ]);
  });

  it("reports an app of a workspace that moves to the version of another one", async () => {
    expect(await check("1.0.0", "1.1.0", workspaces)).toEqual([
      "axios dependency-upgraded needs-action: 0.27.2 → 1.6.0: major upgrade in apps/shop/package.json; resolved from lockfile",
    ]);
  });

  it("reports no upgrade when only a project and its lockfile are deleted", async () => {
    expect(await check("1.1.0", "1.3.0")).toEqual([]);
  });
});
