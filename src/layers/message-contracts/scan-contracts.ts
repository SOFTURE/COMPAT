import { posix } from "node:path";
import type { RefTree } from "../../git/ref-tree.js";
import { err, ok, type Result } from "../../result.js";
import type { LocatedEnum, LocatedType } from "./build-contract-index.js";
import type { ContractSource } from "./config.js";
import { type ContractFailure, parseContracts } from "./parse-contracts.js";
import { createProjectFinder } from "./projects.js";
import type { Using } from "./resolve-types.js";

const READ_CONCURRENCY = 16;

/** What a list of C# files declares at one ref. */
export type SourceScan = {
  files: string[];
  types: LocatedType[];
  enums: LocatedEnum[];
  failures: (ContractFailure & { path: string })[];
};

type ScanOptions = {
  /**
   * Whether the `global using` directives of the projects count also from files outside the list, found by their name
   * (`GlobalUsings.cs`). Needed where the files of the two refs lie in different places of their projects.
   */
  withProjectUsings?: boolean;
};

export const isCsharp = (path: string) => path.toLowerCase().endsWith(".cs");

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await map(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Lists and reads the files matched by `globs`; `null` content (absent) is skipped. */
export async function readFiles(
  tree: RefTree,
  globs: string | string[],
): Promise<Result<[string, string][]>> {
  const listed = await tree.listFiles(globs);
  if (!listed.ok) return err(`cannot list files at ${tree.ref}: ${listed.error}`);
  return readPaths(tree, listed.value);
}

async function readPaths(tree: RefTree, paths: string[]): Promise<Result<[string, string][]>> {
  const contents = await mapWithConcurrency(paths, READ_CONCURRENCY, (path) => tree.readFile(path));
  const files: [string, string][] = [];
  for (const [position, path] of paths.entries()) {
    const content = contents[position] as Result<string | null>;
    if (!content.ok) return err(content.error);
    if (content.value !== null) files.push([path, content.value]);
  }
  return ok(files);
}

/** Reads the contracts in the files of a source. */
export async function scanSource(
  source: ContractSource,
  tree: RefTree,
  options: ScanOptions = {},
): Promise<Result<SourceScan>> {
  const listed = await tree.listFiles(source.files);
  if (!listed.ok) return err(`cannot list files at ${tree.ref}: ${listed.error}`);
  return scanFiles(listed.value.filter(isCsharp), source, tree, options);
}

export async function scanFiles(
  paths: string[],
  source: Pick<ContractSource, "name" | "enumStorage">,
  tree: RefTree,
  { withProjectUsings = false }: ScanOptions = {},
): Promise<Result<SourceScan>> {
  const listed = await tree.listFiles(["**/*.csproj", ...(withProjectUsings ? ["**/*.cs"] : [])]);
  if (!listed.ok) return err(`cannot list projects at ${tree.ref}: ${listed.error}`);
  const findProject = createProjectFinder(listed.value);
  const own = new Set(paths);
  const projects = new Set(paths.map(findProject));
  const usingFiles = listed.value.filter(
    (path) =>
      isCsharp(path) &&
      !own.has(path) &&
      /using/i.test(posix.basename(path)) &&
      findProject(path) !== undefined &&
      projects.has(findProject(path)),
  );
  const files = await readPaths(tree, [...paths, ...usingFiles]);
  if (!files.ok) return files;
  const scan: SourceScan = { files: [], types: [], enums: [], failures: [] };
  const globalUsings: { path: string; usings: Using[] }[] = [];
  for (const [path, text] of files.value) {
    const parsed = parseContracts(text);
    if (parsed.globalUsings.length > 0) globalUsings.push({ path, usings: parsed.globalUsings });
    if (!own.has(path)) continue;
    scan.files.push(path);
    scan.types.push(...parsed.types.map((type) => ({ source: source.name, path, type })));
    scan.enums.push(
      ...parsed.enums.map((contract) => ({
        source: source.name,
        path,
        storage: source.enumStorage,
        contract,
      })),
    );
    scan.failures.push(...parsed.failures.map((failure) => ({ ...failure, path })));
  }
  for (const { path, type } of scan.types) {
    // One in a file outside every project may be compiled into any of them.
    const reaching = globalUsings.filter(({ path: from }) =>
      [undefined, findProject(path)].includes(findProject(from)),
    );
    type.usings = [...type.usings, ...reaching.flatMap(({ usings }) => usings)];
  }
  return ok(scan);
}
