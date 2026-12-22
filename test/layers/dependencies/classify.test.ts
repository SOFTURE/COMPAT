import { describe, expect, it } from "vitest";
import type { RefTree } from "../../../src/git/ref-tree.js";
import {
  addDeclarations,
  applyAccept,
  classifyPackages,
  type PackageIndex,
} from "../../../src/layers/dependencies/classify.js";
import type { WatchEntry } from "../../../src/layers/dependencies/config.js";
import type { Declaration, Ecosystem } from "../../../src/layers/dependencies/declaration.js";
import type { Finding } from "../../../src/model/finding.js";

const tree = (side: "base" | "revision"): RefTree => ({
  side,
  ref: side === "base" ? "v1" : "v2",
  commit: side === "base" ? "a".repeat(40) : "b".repeat(40),
  listFiles: async () => ({ ok: true, value: [] }),
  readFile: async () => ({ ok: true, value: null }),
  materialize: async () => ({ ok: false, error: "not used" }),
});

type Entry = [name: string, version: string, path?: string, ecosystem?: Ecosystem];

function index(...entries: Entry[]): PackageIndex {
  const result: PackageIndex = new Map();
  const declarations: Declaration[] = entries.map(
    ([name, version, path = "Directory.Packages.props", ecosystem = "nuget"], line) => ({
      ecosystem,
      name,
      version,
      path,
      line: line + 1,
    }),
  );
  addDeclarations(result, declarations);
  return result;
}

type Options = { watch?: WatchEntry[]; ignore?: string[]; baseFiles?: string[]; revisionFiles?: string[] };

const classify = (base: PackageIndex, revision: PackageIndex, options: Options = {}) =>
  classifyPackages({
    base,
    revision,
    baseTree: tree("base"),
    revisionTree: tree("revision"),
    watch: options.watch ?? [],
    ignore: options.ignore ?? [],
    baseFiles: new Set(options.baseFiles ?? ["Directory.Packages.props"]),
    revisionFiles: new Set(options.revisionFiles ?? ["Directory.Packages.props"]),
  });
const summary = (findings: Finding[]) => findings.map((f) => `${f.subject} ${f.id} ${f.class}`);

describe("classifyPackages", () => {
  it("compares a project that adopts or drops a lockfile with itself", () => {
    const [api, lock, worker, site] = [
      "src/Api/Api.csproj",
      "src/Api/packages.lock.json",
      "src/Worker/Worker.csproj",
      "src/Site/Site.csproj",
    ] as const;
    const others: Entry[] = [
      ["Npgsql", "7.0.0", worker],
      ["Npgsql", "8.0.0", site],
    ];
    const compare = (before: string, after: string, versions: [string, string]) =>
      classify(
        index(["Npgsql", versions[0], before], ...others),
        index(["Npgsql", versions[1], after], ...others),
        { baseFiles: [before, worker, site], revisionFiles: [after, api, worker, site] },
      ).findings.map((finding) => `${finding.id} ${finding.class} ${finding.message}`);
    expect(compare(api, lock, ["7.0.0", "8.0.0"])).toEqual([
      `dependency-upgraded needs-action 7.0.0 → 8.0.0: major upgrade in ${api}`,
    ]);
    expect(compare(lock, api, ["8.0.0", "7.0.0"])).toEqual([
      `dependency-downgraded needs-action 8.0.0 → 7.0.0: downgraded in ${lock}`,
    ]);
    expect(compare(api, lock, ["8.0.0", "8.0.0"])).toEqual([]);
  });

  describe("a project new in the revision with an older version", () => {
    const API = "src/Api/Api.csproj";
    const classifyNew = (path: string, api = "8.0.3", baseFiles = [API]) =>
      summary(
        classify(index(["Npgsql", "8.0.3", API]), index(["Npgsql", api, API], ["Npgsql", "7.0.0", path]), {
          baseFiles,
          revisionFiles: [API, path],
        }).findings,
      );

    it.each(["src/Worker/Worker.csproj", "src/Worker/packages.lock.json", "web/package.json"])(
      "is no downgrade in %s",
      (path) => {
        expect(classifyNew(path)).toEqual([]);
        expect(classifyNew(path, "9.0.0")).toEqual(["Npgsql dependency-upgraded needs-action"]);
        expect(classifyNew(path, "7.5.0")).toEqual(["Npgsql dependency-downgraded needs-action"]);
      },
    );

    it("is a downgrade when the project was there, or a shared file sets the version", () => {
      const worker = "src/Worker/Worker.csproj";
      const isDowngrade = ["Npgsql dependency-downgraded needs-action"];
      expect(classifyNew(worker, "8.0.3", [API, worker])).toEqual(isDowngrade);
      expect(classifyNew("src/Worker/packages.lock.json", "8.0.3", [API, worker])).toEqual(isDowngrade);
      expect(classifyNew("src/Directory.Packages.props")).toEqual(isDowngrade);
    });

    it("is a downgrade when it may be a project that moved", () => {
      const base = index(["Npgsql", "8.0.3", API], ["Npgsql", "8.0.3", "Worker/Worker.csproj"]);
      const revision = index(["Npgsql", "8.0.3", API], ["Npgsql", "7.0.0", "src/Worker/Worker.csproj"]);
      const { findings } = classify(base, revision, {
        baseFiles: [API, "Worker/Worker.csproj"],
        revisionFiles: [API, "src/Worker/Worker.csproj"],
      });
      expect(summary(findings)).toEqual(["Npgsql dependency-downgraded needs-action"]);
    });
  });

  describe("a project deleted in the revision", () => {
    const base = index(["Npgsql", "8.0.0", "src/Old/Old.csproj"], ["Npgsql", "9.0.0", "src/Api/Api.csproj"]);

    it("gives no finding when the other projects declare what they declared", () => {
      const revision = index(["Npgsql", "9.0.0", "src/Api/Api.csproj"]);
      expect(classify(base, revision, { revisionFiles: ["src/Api/Api.csproj"] }).findings).toEqual([]);
    });

    it("still reports a project that moves to the version of another one", () => {
      const both = ["src/Old/Old.csproj", "src/Api/Api.csproj"];
      const central = index(["Npgsql", "9.0.0", "src/Api/Api.csproj"]);
      expect(summary(classify(base, central, { revisionFiles: both }).findings)).toEqual([
        "Npgsql dependency-upgraded needs-action",
      ]);
      const upgraded = index(["Npgsql", "10.0.0", "src/Api/Api.csproj"]);
      expect(summary(classify(base, upgraded, { revisionFiles: ["src/Api/Api.csproj"] }).findings)).toEqual([
        "Npgsql dependency-upgraded needs-action",
      ]);
      const moved = index(
        ["Npgsql", "9.0.0", "src/Api/Api.csproj"],
        ["Npgsql", "9.0.0", "src/New/New.csproj"],
      );
      const files = ["src/Api/Api.csproj", "src/New/New.csproj"];
      expect(summary(classify(base, moved, { revisionFiles: files }).findings)).toEqual([
        "Npgsql dependency-upgraded needs-action",
      ]);
    });
  });

  it("classifies upgrades by semver and leaves unchanged packages out", () => {
    const { findings } = classify(
      index(
        ["SOFTURE.MessageBroker.Rabbit", "0.4.0"],
        ["Npgsql", "3.1.0"],
        ["Dapper", "2.1.0"],
        ["Polly", "0.4.0"],
      ),
      index(
        ["SOFTURE.MessageBroker.Rabbit", "1.2.0"],
        ["Npgsql", "3.2.0"],
        ["Dapper", "2.1.0"],
        ["Polly", "0.5.0"],
      ),
    );
    expect(summary(findings)).toEqual([
      "Npgsql dependency-upgraded safe",
      "Polly dependency-upgraded needs-action",
      "SOFTURE.MessageBroker.Rabbit dependency-upgraded needs-action",
    ]);
    const rabbit = findings[2] as Finding;
    expect(rabbit.message).toBe("0.4.0 → 1.2.0: major upgrade");
    expect(rabbit.scope).toBe("nuget");
    expect(rabbit.evidence).toEqual([
      { side: "base", ref: "v1", commit: "a".repeat(40), path: "Directory.Packages.props", line: 1 },
      { side: "revision", ref: "v2", commit: "b".repeat(40), path: "Directory.Packages.props", line: 1 },
    ]);
    expect((findings[1] as Finding).message).toBe(
      "0.4.0 → 0.5.0: minor below 1.0, breaking under semver upgrade",
    );
  });

  it("reports added, removed, downgraded and unparseable changes", () => {
    const { findings } = classify(
      index(["Old", "1.0.0"], ["Serilog", "4.1.0"], ["Floating", "1.0.0"]),
      index(["New", "2.0.0"], ["Serilog", "4.0.0"], ["Floating", "$(Missing)"]),
    );
    expect(summary(findings)).toEqual([
      "Floating dependency-changed needs-action",
      "New dependency-added safe",
      "Old dependency-removed safe",
      "Serilog dependency-downgraded needs-action",
    ]);
  });

  it("names the undefined property of an unresolved version in dependency-changed", () => {
    const revision = index(["MassTransit", "$(MassTransitVersion)", "Api.csproj"]);
    const declaration = revision.get("nuget:masstransit")?.declarations[0] as Declaration;
    declaration.unresolved = "$(MassTransitVersion) is not defined in Api.csproj";
    const { findings } = classify(index(["MassTransit", "8.1.0", "Api.csproj"]), revision);
    expect(findings.map((f) => f.message)).toEqual([
      "8.1.0 → $(MassTransitVersion): $(MassTransitVersion) is not defined in Api.csproj; compare by hand",
    ]);
  });

  it("matches NuGet names case-insensitively and npm names exactly", () => {
    expect(summary(classify(index(["npgsql", "3.1.0"]), index(["Npgsql", "3.1.0"])).findings)).toEqual([]);
    const npm = classify(
      index(["React", "18.0.0", "package.json", "npm"]),
      index(["react", "18.0.0", "package.json", "npm"]),
    );
    expect(summary(npm.findings)).toEqual(["React dependency-removed safe", "react dependency-added safe"]);
  });

  it("treats a version that went down in one project as a downgrade", () => {
    const base = index(["Polly", "8.4.0", "A.csproj"], ["Polly", "8.4.0", "B.csproj"]);
    const lowered = index(["Polly", "8.4.0", "A.csproj"], ["Polly", "7.0.0", "B.csproj"]);
    expect(summary(classify(base, lowered).findings)).toEqual(["Polly dependency-downgraded needs-action"]);
    const aligned = classify(
      index(["Polly", "7.2.0", "A.csproj"], ["Polly", "8.4.0", "B.csproj"]),
      index(["Polly", "8.4.0", "A.csproj"], ["Polly", "8.4.0", "B.csproj"]),
    );
    expect(summary(aligned.findings)).toEqual(["Polly dependency-upgraded needs-action"]);
    expect(aligned.findings[0]?.message).toBe("7.2.0, 8.4.0 → 8.4.0: major upgrade");
  });

  describe("a project whose move leaves the versions of all projects the same", () => {
    const files = ["src/Api/Api.csproj", "src/Worker/Worker.csproj", "src/Tools/Tools.csproj"];
    const of = (...versions: string[]) =>
      index(...versions.map((version, at): Entry => ["MassTransit", version, files[at]]));
    const run = (base: string[], revision: string[]) =>
      classify(of(...base), of(...revision), { revisionFiles: files }).findings;

    it.each<[string, string[], string[], string, string]>([
      [
        "an upgrade",
        ["8.2.5", "7.3.1", "7.3.1"],
        ["8.2.5", "8.2.5", "7.3.1"],
        "dependency-upgraded",
        "needs-action",
      ],
      [
        "a minor upgrade",
        ["7.3.1", "7.2.0", "7.2.0"],
        ["7.3.1", "7.3.1", "7.2.0"],
        "dependency-upgraded",
        "safe",
      ],
      [
        "a downgrade",
        ["8.2.5", "8.2.5", "7.3.1"],
        ["8.2.5", "7.3.1", "7.3.1"],
        "dependency-downgraded",
        "needs-action",
      ],
      [
        "a tag",
        ["8.2.5", "latest", "latest"],
        ["8.2.5", "8.2.5", "latest"],
        "dependency-changed",
        "needs-action",
      ],
      [
        "a swap",
        ["8.2.5", "7.3.1", "7.3.1"],
        ["7.3.1", "8.2.5", "7.3.1"],
        "dependency-downgraded",
        "needs-action",
      ],
    ])("reports %s", (_, base, revision, id, findingClass) => {
      expect(summary(run(base, revision))).toEqual([`MassTransit ${id} ${findingClass}`]);
    });

    it("names the versions and the file of the project", () => {
      expect(run(["8.2.5", "7.3.1", "7.3.1"], ["8.2.5", "8.2.5", "7.3.1"])[0]?.message).toBe(
        "7.3.1 → 8.2.5: major upgrade in src/Worker/Worker.csproj",
      );
    });

    it("reports a downgrade beside an upgrade", () => {
      expect(summary(run(["1.2.0", "1.1.0", "1.2.0"], ["1.1.0", "1.1.0", "1.3.0"]))).toEqual([
        "MassTransit dependency-downgraded needs-action",
      ]);
    });

    it("reports nothing when no project moves", () => {
      expect(run(["8.2.5", "7.3.1", "7.3.1"], ["8.2.5", "7.3.1", "7.3.1"])).toEqual([]);
    });
  });

  it("ignores the same version written differently", () => {
    expect(classify(index(["Polly", "8.4"]), index(["Polly", "8.4.0"])).findings).toEqual([]);
  });

  it("raises watched packages, never lowers them, and prints release notes", () => {
    const { findings } = classify(
      index(["SOFTURE.Auth", "1.0.0"], ["SOFTURE.Mail", "0.1.0"]),
      index(["SOFTURE.Auth", "1.0.1"], ["SOFTURE.Mail", "1.0.0"]),
      {
        watch: [
          {
            name: "softure.*",
            class: "needs-action",
            releaseNotes: "https://github.com/SOFTURE/Auth/releases",
          },
          { name: "SOFTURE.Mail", class: "safe" },
        ],
      },
    );
    expect(findings.map((f) => [f.subject, f.class, f.message])).toEqual([
      [
        "SOFTURE.Auth",
        "needs-action",
        "1.0.0 → 1.0.1: patch upgrade; watched package (softure.*); release notes: https://github.com/SOFTURE/Auth/releases",
      ],
      [
        "SOFTURE.Mail",
        "needs-action",
        "0.1.0 → 1.0.0: major upgrade; release notes: https://github.com/SOFTURE/Auth/releases",
      ],
    ]);
  });

  it("skips ignored packages and counts them", () => {
    const result = classify(
      index(["xunit", "2.9.0"], ["Microsoft.CodeAnalysis.CSharp", "4.0.0"], ["Npgsql", "3.1.0"]),
      index(["xunit", "3.0.0"], ["Microsoft.CodeAnalysis.CSharp", "5.0.0"], ["Npgsql", "3.1.0"]),
      { ignore: ["xunit*", "Microsoft.CodeAnalysis.*"] },
    );
    expect(result.findings).toEqual([]);
    expect(result.ignoredCount).toBe(2);
  });
});

describe("applyAccept", () => {
  it("accepts by id and name and reports usage", () => {
    const { findings } = classify(
      index(["Npgsql", "3.1.0"]),
      index(["Npgsql", "4.0.0"], ["Dapper", "2.1.0"]),
    );
    const result = applyAccept(findings, [
      { id: "dependency-upgraded", name: "npgsql", reason: "reviewed" },
      { id: "dependency-removed", name: "Dapper", reason: "stale" },
    ]);
    expect(result.findings.map((f) => [f.subject, f.accepted?.reason])).toEqual([
      ["Dapper", undefined],
      ["Npgsql", "reviewed"],
    ]);
    expect(result.usage.map((u) => u.count)).toEqual([1, 0]);
  });

  it("accepts an entry with from and to only for that transition", () => {
    const { findings, transitions } = classify(index(["Rabbit", "0.4.0"]), index(["Rabbit", "^1.2.0"]));
    const result = applyAccept(
      findings,
      [{ id: "dependency-upgraded", name: "Rabbit", from: "0.4.0", to: "1.2.0", reason: "reviewed" }],
      transitions,
    );
    expect(result.findings[0]?.accepted).toEqual({ reason: "reviewed" });
    expect(result.usage).toEqual([expect.objectContaining({ count: 1, stale: [], acceptedBreaking: true })]);
  });

  it("does not accept a later transition and reports it as stale", () => {
    const { findings, transitions } = classify(index(["Rabbit", "1.2.0"]), index(["Rabbit", "2.0.0"]));
    const result = applyAccept(
      findings,
      [{ id: "dependency-upgraded", name: "Rabbit", from: "0.4.0", to: "1.2.0", reason: "reviewed" }],
      transitions,
    );
    expect(result.findings[0]?.accepted).toBeUndefined();
    expect(result.usage).toEqual([
      expect.objectContaining({ count: 0, stale: ["1.2.0 → 2.0.0"], acceptedBreaking: false }),
    ]);
  });

  it("matches a to-only entry against any base version", () => {
    const { findings, transitions } = classify(index(["Rabbit", "0.9.0"]), index(["Rabbit", "1.2.0"]));
    const result = applyAccept(
      findings,
      [{ id: "dependency-upgraded", name: "Rabbit", to: "1.2.0", reason: "reviewed" }],
      transitions,
    );
    expect(result.usage[0]?.count).toBe(1);
  });
});
