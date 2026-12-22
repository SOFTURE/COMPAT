import { posix } from "node:path";
import type { RefTree } from "../../git/ref-tree.js";
import { ok, type Result } from "../../result.js";
import { isRecord, parseJson } from "../dependencies/lockfile.js";
import type { Token } from "../persisted-enums/tokenize.js";
import { isPunctuation, type Scan } from "./type-shape.js";

const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/** Versions that point into the repository, so the package is the client's own code. */
const LOCAL_VERSION = /^(?:workspace|file|link|portal):/;
/** The marker of the usual aliases of the client's own root: `@/api`, `~/api`, `~api`, `#api`, `$api`. */
const ALIAS_MARKER = /^(?:@\/|[~#$]\/?)/;
const SCRIPT_EXTENSION = /(?:\.d)?\.(?:[cm]?[jt]sx?|vue|svelte)$/;

/** What the manifests of one ref say about package names. */
export type ClientPackages = {
  /** Packages installed from a registry. */
  installed: ReadonlySet<string>;
  /** Folders of the packages of the repository itself, by name; `""` for the root. */
  local: ReadonlyMap<string, string>;
};

/**
 * The packages the manifests of one ref install or declare. `undefined` when no manifest can be read: then nothing
 * tells a package from a path alias.
 */
export async function readClientPackages(tree: RefTree): Promise<Result<ClientPackages | undefined>> {
  const listed = await tree.listFiles(["**/package.json"]);
  if (!listed.ok) return listed;
  const paths = listed.value.filter((path) => !path.split("/").includes("node_modules"));
  const installed = new Set<string>();
  const local = new Map<string, string>();
  for (const path of paths) {
    const text = await tree.readFile(path);
    if (!text.ok) return text;
    const parsed = parseJson(text.value ?? "", path);
    if (!parsed.ok || !isRecord(parsed.value)) return ok(undefined);
    if (typeof parsed.value.name === "string") local.set(parsed.value.name, getFolder(path));
    for (const section of SECTIONS) {
      const entries = parsed.value[section];
      if (!isRecord(entries)) continue;
      for (const [name, version] of Object.entries(entries)) {
        if (typeof version === "string" && !LOCAL_VERSION.test(version)) installed.add(name);
      }
    }
  }
  if (paths.length === 0) return ok(undefined);
  for (const name of local.keys()) installed.delete(name);
  return ok({ installed, local });
}

function getFolder(path: string): string {
  const folder = posix.dirname(path);
  return folder === "." ? "" : folder;
}

const isInFolder = (path: string, folder: string) => folder === "" || path.startsWith(`${folder}/`);

/** A name another module gives: `default`, `*` for all of it, or the name it exports. */
type Origin = { specifier: string; name: string };

type ModuleNames = {
  /** The token ranges `[start, end)` of its `import` and `export` lists. */
  clauses: { start: number; end: number }[];
  /** Names the file binds by an import. */
  imports: Map<string, Origin>;
  /** Names it exports by a list or as its default, from itself or from another module. */
  exports: Map<string, { specifier?: string; name: string }>;
  /** Modules of `export * from`. */
  stars: string[];
};

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);

/** The items of `{ a, type b, c as d }` between the braces, as the name before and after `as`; types only when wanted. */
function readNameList(s: Scan, open: number, withTypes: boolean): { from: string; to: string }[] {
  const names: { from: string; to: string }[] = [];
  const close = s.match[open] ?? open;
  let words: string[] = [];
  for (let index = open + 1; index <= close; index++) {
    const token = s.tokens[index] as Token;
    if (index < close && !isPunctuation(token, ",")) {
      words.push(token.text);
      continue;
    }
    // `type User`, but `type as Kind` renames a value called `type`.
    const isType = words.length === 2 || words.length === 4;
    if (isType) words = withTypes ? words.slice(1) : [];
    const [from, , to] = words;
    if (from !== undefined) names.push({ from, to: to ?? from });
    words = [];
  }
  return names;
}

/**
 * The `import` and `export` statements of a file, as far as they pass names between modules; without types, those that
 * the source marks as `type` are left out.
 */
function readModuleNames(s: Scan, withTypes = true): ModuleNames {
  const { tokens, match } = s;
  const names: ModuleNames = { clauses: [], imports: new Map(), exports: new Map(), stars: [] };
  const readSpecifier = (from: number) =>
    isWord(tokens[from], "from") && tokens[from + 1]?.kind === "string" ? tokens[from + 1]?.text : undefined;
  for (let index = 0; index < tokens.length; index++) {
    if ((s.block[index] ?? -1) >= 0 || (s.paren[index] ?? -1) >= 0) continue;
    const isExport = isWord(tokens[index], "export");
    if (!isExport && !isWord(tokens[index], "import")) continue;
    let cursor = index + 1;
    // `import type User from`, but `import type from` binds a value called `type`.
    if (isWord(tokens[cursor], "type") && !isWord(tokens[cursor + 1], "from")) {
      if (!withTypes) continue;
      cursor++;
    }
    if (isExport && isWord(tokens[cursor], "default")) {
      cursor++;
      while (/^(?:abstract|async|class|function|interface|enum)$/.test(tokens[cursor]?.text ?? "")) cursor++;
      if (isWord(tokens[cursor])) names.exports.set("default", { name: (tokens[cursor] as Token).text });
      continue;
    }
    const found: { from: string; to: string }[] = [];
    let isStar = false;
    if (!isExport && isWord(tokens[cursor])) {
      found.push({ from: "default", to: (tokens[cursor] as Token).text });
      cursor += isPunctuation(tokens[cursor + 1], ",") ? 2 : 1;
    }
    if (isPunctuation(tokens[cursor], "*")) {
      isStar = !isWord(tokens[cursor + 1], "as");
      if (!isStar) found.push({ from: "*", to: tokens[cursor + 2]?.text ?? "" });
      cursor += isStar ? 1 : 3;
    } else if (isPunctuation(tokens[cursor], "{")) {
      found.push(...readNameList(s, cursor, withTypes));
      cursor = (match[cursor] ?? cursor) + 1;
    }
    const specifier = readSpecifier(cursor);
    if (found.length > 0 || isStar) names.clauses.push({ start: index, end: cursor });
    if (isExport && isStar && specifier !== undefined) names.stars.push(specifier);
    for (const { from, to } of found) {
      if (isExport) names.exports.set(to, { name: from, ...(specifier === undefined ? {} : { specifier }) });
      else if (specifier !== undefined) names.imports.set(to, { specifier, name: from });
    }
  }
  return names;
}

/**
 * The modules whose values a source passes on: `./pets` of `export * from "./pets"`, and of an import of it whose name
 * the source exports.
 */
export function readPassedOnModules(s: Scan): string[] {
  const { imports, exports, stars } = readModuleNames(s, false);
  const named = [...exports.values()].flatMap(
    ({ specifier, name }) => specifier ?? imports.get(name)?.specifier ?? [],
  );
  return [...new Set([...stars, ...named])];
}

export type ModuleFile = {
  path: string;
  s: Scan;
  declared: ReadonlySet<string>;
  /** Type parameters of its functions and types, which may hide an import of the same name. */
  typeParameters: ReadonlySet<string>;
};

type ModuleOptions = {
  /** The files that were read as a whole, with the names each declares. */
  files: readonly ModuleFile[];
  /** The generated client and the names of its types. */
  client: { path: string; declared: ReadonlySet<string> };
  packages: ClientPackages | undefined;
};

export type NameResolver = {
  /** Whether the file declares or imports the name; one it does neither with is global. */
  isBound(path: string, name: string): boolean;
  /**
   * The file that declares what `name` means in the file at `path`, when the import leads to a file that was read and
   * the name stays the same on the way. `undefined` otherwise: an unread file may declare another type of that name.
   */
  findDeclaringFile(path: string, name: string): string | undefined;
  /**
   * Where a name of all exports of a module (`import * as api`) leads: `read` to the file at `target`, `unread` to a
   * module nobody read, which may pass on its exports. `undefined` for a name that stands for no whole module.
   */
  leadsTo(path: string, name: string, target: string): "read" | "unread" | "elsewhere" | undefined;
  /** Whether the file imports the name from the file at `target`, directly or through files that pass it on. */
  isImportOf(path: string, name: string, target: string): boolean;
  /**
   * The names under which the file imports the default export (`default`) or the whole module (`*`) of the file at
   * `target`, or passes them on.
   */
  listModuleNames(
    path: string,
    target: string,
  ): { name: string; origin: "default" | "*"; isPassedOn: boolean }[];
  /**
   * Whether a specifier in the file may lead to the file at `target`. One that leads to no file that was read does when
   * it ends with the name of the target, or names a package of the repository that holds it.
   */
  mayLeadTo(path: string, specifier: string, target: string): boolean;
  /** Whether the file imports the name from an installed package. */
  isInstalled(path: string, name: string): boolean;
  /** Whether the token at `index` stands in an `import` or `export` list. */
  isInModuleClause(path: string, index: number): boolean;
};

/** `@acme/api` of `@acme/api/client`, `lodash` of `lodash/get`. */
function getPackageName(specifier: string): string {
  return specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
}

/** The last name of a module: `client` of `@/api/client`, `./client.ts` and `./client/index`. */
const getModuleName = (path: string) =>
  posix.basename(path.replace(SCRIPT_EXTENSION, "").replace(/\/index$/, ""));

type ModuleFinder = {
  /** Whether a specifier names a package installed from a registry. */
  isPackage(specifier: string): boolean;
  /** The files a specifier may name: one for a path, those of the folder for a package of the repository. */
  findModules(from: string, written: string): string[];
};

/** Finds the files that the specifiers of imports and exports name among `paths`. */
export function createModuleFinder(
  paths: readonly string[],
  packages: ClientPackages | undefined,
): ModuleFinder {
  const byModule = new Map<string, string>();
  for (const path of paths) byModule.set(path.replace(SCRIPT_EXTENSION, ""), path);
  // `./api` names `api.ts` before `api/index.ts`.
  for (const path of paths) {
    const module = path.replace(SCRIPT_EXTENSION, "");
    const folder = getFolder(module);
    if (posix.basename(module) === "index" && !byModule.has(folder)) byModule.set(folder, path);
  }

  const isPackage = (specifier: string): boolean => {
    if (packages === undefined || /^\.\.?(?:\/|$)/.test(specifier) || ALIAS_MARKER.test(specifier))
      return false;
    const name = getPackageName(specifier);
    if (packages.local.has(name)) return false;
    const typings = `@types/${name.replace(/^@/, "").replace("/", "__")}`;
    return packages.installed.has(name) || packages.installed.has(typings);
  };

  const findModules = (from: string, written: string): string[] => {
    const specifier = written.replace(SCRIPT_EXTENSION, "");
    if (/^\.\.?(?:\/|$)/.test(specifier)) {
      const module = posix.join(getFolder(from), specifier).replace(/\/$/, "");
      const path = byModule.get(module === "." ? "" : module);
      return path === undefined ? [] : [path];
    }
    if (!ALIAS_MARKER.test(specifier)) {
      if (packages === undefined) return [];
      const name = getPackageName(specifier);
      const folder = packages.local.get(name);
      if (folder !== undefined) return findPackageFiles(folder, specifier.slice(name.length + 1));
      if (isPackage(specifier)) return [];
    }
    // An alias stands for a folder above the file that uses it.
    const tail = specifier.replace(ALIAS_MARKER, "");
    const tails = ALIAS_MARKER.test(specifier) ? [tail] : [tail, tail.split("/").slice(1).join("/")];
    for (const candidate of tails) {
      if (candidate === "") continue;
      const found = new Set<string>();
      for (const [module, path] of byModule) {
        if (module !== candidate && !module.endsWith(`/${candidate}`)) continue;
        const root = module.slice(0, Math.max(0, module.length - candidate.length - 1));
        if (isInFolder(from, root)) found.add(path);
      }
      if (found.size > 0) return found.size === 1 ? [...found] : [];
    }
    return [];
  };

  const findPackageFiles = (folder: string, rest: string): string[] => {
    const at = (module: string) => byModule.get(posix.join(folder, module));
    const entry = [rest, posix.join("src", rest)].map(at).find((path) => path !== undefined);
    if (entry !== undefined) return [entry];
    return rest === "" ? paths.filter((path) => isInFolder(path, folder)) : [];
  };

  return { isPackage, findModules };
}

/** Follows names through the imports and exports of the client's own files. */
export function createNameResolver({ files, client, packages }: ModuleOptions): NameResolver {
  const declared = new Map(files.map((file) => [file.path, file.declared]));
  declared.set(client.path, client.declared);
  const modules = new Map(files.map((file) => [file.path, readModuleNames(file.s)]));
  const typeParameters = new Map(files.map((file) => [file.path, file.typeParameters]));
  const { isPackage, findModules } = createModuleFinder([...declared.keys()], packages);

  const follow = (from: string, origin: Origin, wanted: string, seen: Set<string>): string | undefined => {
    const found = findModules(from, origin.specifier);
    const results = found.map((path) => findExport(path, origin.name, wanted, new Set(seen)));
    const known = [...new Set(results.filter((path) => path !== undefined))];
    return known.length === 1 ? known[0] : undefined;
  };

  /** The file that declares the export `name` of the module at `path`, when it declares it as `wanted`. */
  const findExport = (path: string, name: string, wanted: string, seen: Set<string>): string | undefined => {
    const key = `${path}\0${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const module = modules.get(path);
    const listed = module?.exports.get(name);
    if (listed !== undefined) {
      // Types are known by their own name, so one that changes on the way is lost.
      const isDefault = listed.name === "default" && listed.specifier !== undefined;
      if (listed.name !== wanted && !isDefault) return undefined;
      return listed.specifier === undefined
        ? findVisible(path, wanted, seen)
        : follow(path, { specifier: listed.specifier, name: listed.name }, wanted, seen);
    }
    if (name === "default") return undefined;
    if (declared.get(path)?.has(name)) return path;
    for (const specifier of module?.stars ?? []) {
      const found = follow(path, { specifier, name }, wanted, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  const findVisible = (path: string, name: string, seen: Set<string>): string | undefined => {
    if (typeParameters.get(path)?.has(name)) return undefined;
    if (declared.get(path)?.has(name)) return path;
    const origin = modules.get(path)?.imports.get(name);
    if (origin === undefined || (origin.name !== name && origin.name !== "default")) return undefined;
    return follow(path, origin, name, seen);
  };

  /** The module whose exports `name` of the module at `path` holds as a whole, and the file that says so. */
  const findNamespace = (path: string, origin: Origin, seen: Set<string>): [string, string] | undefined => {
    if (origin.name === "*") return [path, origin.specifier];
    const key = `${path}\0${origin.specifier}\0${origin.name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    for (const module of findModules(path, origin.specifier)) {
      const listed = modules.get(module)?.exports.get(origin.name);
      const next =
        listed?.specifier === undefined
          ? modules.get(module)?.imports.get(listed?.name ?? "")
          : { specifier: listed.specifier, name: listed.name };
      const passedOn = [
        ...(next === undefined ? [] : [next]),
        ...(listed === undefined
          ? (modules.get(module)?.stars ?? []).map((specifier) => ({ specifier, name: origin.name }))
          : []),
      ];
      for (const item of passedOn) {
        const found = findNamespace(module, item, seen);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };

  const reach = (
    from: string,
    specifier: string,
    target: string,
    seen: Set<string>,
  ): "read" | "unread" | "elsewhere" => {
    const found = findModules(from, specifier);
    if (found.length === 0) return isPackage(specifier) ? "elsewhere" : "unread";
    if (found.includes(target)) return "read";
    let result: "unread" | "elsewhere" = "elsewhere";
    for (const module of found) {
      if (seen.has(module)) continue;
      seen.add(module);
      for (const star of modules.get(module)?.stars ?? []) {
        const next = reach(module, star, target, seen);
        if (next === "read") return next;
        if (next === "unread") result = next;
      }
    }
    return result;
  };

  const mayLeadTo = (path: string, specifier: string, target: string): boolean => {
    const lead = reach(path, specifier, target, new Set());
    if (lead !== "unread") return lead === "read";
    const folder = packages?.local.get(getPackageName(specifier));
    if (folder !== undefined) return isInFolder(target, folder);
    return getModuleName(specifier) === getModuleName(target);
  };

  return {
    mayLeadTo,
    leadsTo: (path, name, target) => {
      const origin = modules.get(path)?.imports.get(name);
      const namespace = origin && findNamespace(path, origin, new Set());
      return namespace && reach(...namespace, target, new Set());
    },
    isImportOf: (path, name, target) => {
      const origin = modules.get(path)?.imports.get(name);
      return origin !== undefined && reach(path, origin.specifier, target, new Set()) === "read";
    },
    listModuleNames: (path, target) => {
      const { imports, exports } = modules.get(path) ?? {};
      return [
        ...[...(imports ?? [])].map(([name, origin]) => ({ name, origin, isPassedOn: false })),
        ...[...(exports ?? [])].map(([name, origin]) => ({ name, origin, isPassedOn: true })),
      ].flatMap(({ name, origin, isPassedOn }) =>
        (origin.name === "default" || origin.name === "*") &&
        origin.specifier !== undefined &&
        mayLeadTo(path, origin.specifier, target)
          ? [{ name, origin: origin.name, isPassedOn }]
          : [],
      );
    },
    isInstalled: (path, name) => {
      const origin = modules.get(path)?.imports.get(name);
      return origin !== undefined && isPackage(origin.specifier);
    },
    isInModuleClause: (path, index) =>
      modules.get(path)?.clauses.some(({ start, end }) => index >= start && index < end) === true,
    isBound: (path, name) =>
      declared.get(path)?.has(name) === true ||
      typeParameters.get(path)?.has(name) === true ||
      modules.get(path)?.imports.has(name) === true,
    findDeclaringFile: (path, name) => findVisible(path, name, new Set()),
  };
}
