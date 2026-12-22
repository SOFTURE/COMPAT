export const ECOSYSTEMS = ["nuget", "npm"] as const;

export type Ecosystem = (typeof ECOSYSTEMS)[number];

/**
 * How a lockfile resolved a version: `lockfile` for a direct dependency, `transitive` for a watched package
 * installed only as a dependency of another one.
 */
export type Resolution = "lockfile" | "transitive";

/**
 * One package version a file declares or a lockfile resolves at one ref; `resolution` is absent for a
 * manifest. `unresolved` says why a version still holds an MSBuild `$(Property)`.
 */
export type Declaration = {
  ecosystem: Ecosystem;
  name: string;
  version: string;
  path: string;
  line: number;
  unresolved?: string;
  resolution?: Resolution;
};

/** NuGet package ids are case-insensitive; npm names are compared as written. */
export function getPackageKey(ecosystem: Ecosystem, name: string): string {
  return `${ecosystem}:${ecosystem === "nuget" ? name.toLowerCase() : name}`;
}
