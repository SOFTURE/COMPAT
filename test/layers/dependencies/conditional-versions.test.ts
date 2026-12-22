import { describe, expect, it } from "vitest";
import type { RefTree } from "../../../src/git/ref-tree.js";
import {
  addDeclarations,
  applyAccept,
  classifyPackages,
  type PackageIndex,
} from "../../../src/layers/dependencies/classify.js";
import { evaluateMsbuildProperties } from "../../../src/layers/dependencies/msbuild-properties.js";
import { readNuget } from "../../../src/layers/dependencies/read-nuget.js";
import { ok } from "../../../src/result.js";

const PROPS = "Directory.Packages.props";

async function readIndex(properties: string): Promise<PackageIndex> {
  const text = `<Project>${properties}<ItemGroup><PackageVersion Include="Npgsql" Version="$(DbVersion)" /></ItemGroup></Project>`;
  const evaluated = await evaluateMsbuildProperties({
    path: PROPS,
    readFile: async (path) => ok(path === PROPS ? text : null),
  });
  if (!evaluated.ok) throw new Error(evaluated.error);
  const index: PackageIndex = new Map();
  addDeclarations(index, readNuget(text, PROPS, evaluated.value));
  return index;
}

async function compare(base: string, revision: string) {
  const { findings } = classify(await readIndex(base), await readIndex(revision));
  return findings.map(({ id, class: findingClass, message }) => ({ id, class: findingClass, message }));
}

function classify(base: PackageIndex, revision: PackageIndex) {
  const tree = (side: "base" | "revision") => ({ side, ref: side, commit: side }) as RefTree;
  return classifyPackages({
    base,
    revision,
    baseTree: tree("base"),
    revisionTree: tree("revision"),
    watch: [],
    ignore: [],
    baseFiles: new Set([PROPS]),
    revisionFiles: new Set([PROPS]),
  });
}

const group = (version: string, attributes = "") =>
  `<PropertyGroup${attributes}><DbVersion>${version}</DbVersion></PropertyGroup>`;
const forNet9 = ` Condition="'$(TargetFramework)' == 'net9.0'"`;
const conditional = (net8: string, net9: string) => group(net8) + group(net9, forNet9);
const chosen = (net8: string, net9: string) =>
  `<Choose><When${forNet9}>${group(net9)}</When><Otherwise>${group(net8)}</Otherwise></Choose>`;

describe("a version that conditions choose", () => {
  it.each([
    ["the condition of a group", conditional],
    ["a <Choose>", chosen],
  ])("reports a value of it that changes under %s", async (_, write) => {
    const changed = await compare(write("8.0.0", "9.0.0"), write("8.0.0", "10.0.0"));
    expect(changed).toEqual([
      {
        id: "dependency-changed",
        class: "needs-action",
        message: expect.stringMatching(/10\.0\.0.*; at the base \$\(DbVersion\)=8\.0\.0 \| 9\.0\.0;/),
      },
    ]);
    expect(await compare(write("8.0.0", "9.0.0"), write("8.0.0", "9.0.0"))).toEqual([]);
  });

  it("does not report the same values in another order", async () => {
    expect(await compare(conditional("8.0.0", "9.0.0"), conditional("9.0.0", "8.0.0"))).toEqual([]);
    expect(await compare(conditional("8.0.0", "9.0.0"), chosen("8.0.0", "9.0.0"))).toEqual([]);
  });

  it("keeps a version that a group behind a <Choose> settles", async () => {
    const changed = await compare(
      chosen("8.0.0", "9.0.0") + group("7.0.0"),
      chosen("8.0.0", "10.0.0") + group("7.0.1"),
    );
    expect(changed).toEqual([
      { id: "dependency-upgraded", class: "safe", message: "7.0.0 → 7.0.1: patch upgrade" },
    ]);
  });

  it("is accepted for the values that were reviewed", async () => {
    const accept = async (from: string, to: string, [before, after]: [string, string]) => {
      const { findings, transitions } = classify(await readIndex(before), await readIndex(after));
      const entry = { id: "dependency-changed" as const, name: "Npgsql", from, to, reason: "reviewed" };
      const accepted = applyAccept(findings, [entry], transitions);
      return { isAccepted: accepted.findings[0]?.accepted !== undefined, stale: accepted.usage[0]?.stale };
    };
    const reviewed: [string, string] = [conditional("8.0.0", "9.0.0"), conditional("8.0.0", "10.0.0")];
    const later: [string, string] = [conditional("8.0.0", "10.0.0"), conditional("8.0.0", "11.0.0")];
    expect(await accept("9.0.0", "10.0.0", reviewed)).toEqual({ isAccepted: true, stale: [] });
    const stale = ["10.0.0, 8.0.0 → 11.0.0, 8.0.0"];
    expect(await accept("9.0.0", "10.0.0", later)).toEqual({ isAccepted: false, stale });
    expect(await accept("$(DbVersion)", "$(DbVersion)", later)).toEqual({ isAccepted: false, stale });
  });

  it("names the values of a version that holds several such properties", async () => {
    const parts = (major: string, minor: string) =>
      group("$(Major).$(Minor)", "") +
      `<PropertyGroup${forNet9}><Major>${major}</Major><Minor>${minor}</Minor></PropertyGroup>`;
    const first = "<PropertyGroup><Major>8</Major><Minor>0</Minor></PropertyGroup>";
    const text = `<Project>${first}${parts("9", "1")}<ItemGroup><PackageVersion Include="Npgsql" Version="$(Major).$(Minor)" /></ItemGroup></Project>`;
    const [declaration] = readNuget(text, PROPS);
    expect(declaration?.versions).toEqual(["$(Major).$(Minor) ($(Major)=8 | 9; $(Minor)=0 | 1)"]);
  });

  it.each(["Version", "VersionOverride"])("reads every <%s> of one reference", async (element) => {
    const read = (net9: string) => {
      const index: PackageIndex = new Map();
      const child = (condition: string, version: string) =>
        `<${element} Condition="${condition}">${version}</${element}>`;
      const text = `<Project><ItemGroup><PackageReference Include="Npgsql">${child("a", "8.0.0")}${child("b", net9)}</PackageReference></ItemGroup></Project>`;
      addDeclarations(index, readNuget(text, PROPS));
      return index;
    };
    const { findings } = classify(read("9.0.0"), read("10.0.0"));
    expect(findings.map(({ id, message }) => `${id} ${message}`)).toEqual([
      "dependency-upgraded 8.0.0, 9.0.0 → 10.0.0, 8.0.0: major upgrade",
    ]);
  });
});
