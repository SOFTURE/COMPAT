import { describe, expect, it } from "vitest";
import type { RefTree } from "../../../src/git/ref-tree.js";
import {
  addDeclarations,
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
  const tree = (side: "base" | "revision") => ({ side, ref: side, commit: side }) as RefTree;
  const { findings } = classifyPackages({
    base: await readIndex(base),
    revision: await readIndex(revision),
    baseTree: tree("base"),
    revisionTree: tree("revision"),
    watch: [],
    ignore: [],
    baseFiles: new Set([PROPS]),
    revisionFiles: new Set([PROPS]),
  });
  return findings.map(({ id, class: findingClass, message }) => ({ id, class: findingClass, message }));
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
});
