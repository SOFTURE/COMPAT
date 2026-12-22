import { createLineLocator } from "../text.js";
import type { Declaration } from "./declaration.js";
import {
  blankComments,
  decodeEntities,
  type EvaluatedProperties,
  readAttributes,
  readOwnProperties,
} from "./msbuild-properties.js";

const ITEM_NAMES = ["PackageVersion", "PackageReference", "GlobalPackageReference"];
/** The start tag of a package item; the third group is the `/` of a self-closing one. */
const ITEM_START = new RegExp(`<(${ITEM_NAMES.join("|")})\\b([^>]*?)(\\/)?>`, "g");
const ITEM_END = new Map(ITEM_NAMES.map((name) => [name, new RegExp(`</${name}\\s*>`)]));

type Item = { index: number; attributes: string; body: string | undefined };

/**
 * The package items of an MSBuild text, each with the text between its tags when it has an end tag. An item
 * ends before the next one starts, so each stretch of the text is read once however many items lack an end tag.
 */
function readItems(source: string): Item[] {
  const starts = [...source.matchAll(ITEM_START)];
  return starts.map((start, position) => {
    const item: Item = { index: start.index, attributes: start[2] as string, body: undefined };
    if (start[3] !== undefined) return item;
    const from = start.index + start[0].length;
    const rest = source.slice(from, starts[position + 1]?.index ?? source.length);
    const end = ITEM_END.get(start[1] as string)?.exec(rest) ?? null;
    return end === null ? item : { ...item, body: rest.slice(0, end.index) };
  });
}
const PROPERTY_REFERENCE = /\$\(([\w.-]+)\)/g;

/** The values of the child elements of that name; several, each under a condition, give one per target framework. */
function readChildren(body: string | undefined, name: string): string[] {
  if (body === undefined) return [];
  const matches = body.matchAll(new RegExp(`<${name}\\b[^>]*>([^<]*)</${name}\\s*>`, "gi"));
  return [...new Set([...matches].map((match) => decodeEntities(match[1] as string).trim()))];
}

/** Expands `$(Name)` from the evaluated properties once; unknown and ambiguous names stay as written. */
function expandProperties(value: string, evaluated: EvaluatedProperties): string {
  return value.replace(PROPERTY_REFERENCE, (reference, name: string) => {
    const key = name.toLowerCase();
    return evaluated.ambiguous.has(key) ? reference : (evaluated.properties.get(key) ?? reference);
  });
}

/** The values of the ambiguous properties a version holds, to compare two refs that both write `$(EfVersion)`. */
function listValues(version: string, { ambiguous }: EvaluatedProperties): string | undefined {
  const names = [...new Set([...version.matchAll(PROPERTY_REFERENCE)].map((match) => match[1] as string))];
  const listed = names.flatMap((name) => {
    const values = ambiguous.get(name.toLowerCase());
    return values === undefined ? [] : [`$(${name})=${[...values].sort().join(" | ")}`];
  });
  return listed.length === 0 ? undefined : listed.sort().join("; ");
}

/** The versions that the values of a property leave open; the listed values where the version holds several of these. */
function listVersions(version: string, values: string, { ambiguous }: EvaluatedProperties): string[] {
  const names = [...version.matchAll(PROPERTY_REFERENCE)].map((match) => (match[1] as string).toLowerCase());
  const options = new Set(names).size === 1 ? ambiguous.get(names[0] as string) : undefined;
  return options === undefined
    ? [`${version} (${values})`]
    : options.map((option) => version.replace(PROPERTY_REFERENCE, () => option));
}

/** Why a version still holds `$(...)` after expansion. */
function describeUnresolved(version: string, path: string, evaluated: EvaluatedProperties): string {
  const names = [...new Set([...version.matchAll(PROPERTY_REFERENCE)].map((match) => match[1] as string))];
  if (names.length === 0) return "a property function is not evaluated";
  const reasons: string[] = [];
  const undefinedNames = names.filter((name) => !evaluated.ambiguous.has(name.toLowerCase()));
  for (const name of names) {
    const values = evaluated.ambiguous.get(name.toLowerCase());
    if (values !== undefined)
      reasons.push(`$(${name}) has different values under conditions (${values.join(" | ")})`);
  }
  if (undefinedNames.length > 0) {
    const skipped =
      evaluated.skippedImports.length === 0
        ? ""
        : `; imports not followed: ${evaluated.skippedImports.join("; ")}`;
    reasons.push(
      `${undefinedNames.map((name) => `$(${name})`).join(", ")} is not defined in ${path}, its Directory.Build.props, ` +
        `Directory.Packages.props, Directory.Build.targets or in-repository imports${skipped}`,
    );
  }
  return reasons.join("; ");
}

/**
 * Reads the package versions an MSBuild file declares: central `PackageVersion` entries,
 * `PackageReference` and `GlobalPackageReference` with a version. A reference without a version
 * takes it from the central file, which is read on its own. `$(Name)` expands from `evaluated`
 * (see `evaluateMsbuildProperties`), or from the file's own properties without it.
 */
export function readNuget(text: string, path: string, evaluated?: EvaluatedProperties): Declaration[] {
  const source = blankComments(text);
  const properties = evaluated ?? readOwnProperties(source);
  const declarations: Declaration[] = [];
  const getLine = createLineLocator(source);
  for (const item of readItems(source)) {
    const attributes = readAttributes(item.attributes);
    const name = attributes.get("include") ?? attributes.get("update");
    if (name === undefined || name === "" || name.includes("$(")) continue;
    const read = (name: string) => {
      const attribute = attributes.get(name.toLowerCase());
      return attribute === undefined ? readChildren(item.body, name) : [attribute];
    };
    const overrides = read("VersionOverride");
    for (const version of overrides.length > 0 ? overrides : read("Version")) {
      if (version === "") continue;
      const expanded = expandProperties(version, properties);
      const declaration: Declaration = {
        ecosystem: "nuget",
        name,
        version: expanded,
        path,
        line: getLine(item.index),
      };
      if (expanded.includes("$(")) {
        declaration.unresolved = describeUnresolved(expanded, path, properties);
        const values = listValues(expanded, properties);
        if (values !== undefined) {
          declaration.values = values;
          declaration.versions = listVersions(expanded, values, properties);
        }
      }
      declarations.push(declaration);
    }
  }
  return declarations;
}
