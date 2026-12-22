import type { RefTree } from "../../git/ref-tree.js";
import { err, ok, type Result } from "../../result.js";
import { type Declaration, type Ecosystem, getPackageKey, type Resolution } from "./declaration.js";
import type { LockedVersion, NpmLockfile } from "./lockfile.js";
import { readNugetLock } from "./read-nuget-lock.js";
import { readPackageLock } from "./read-package-lock.js";
import { readPnpmLock } from "./read-pnpm-lock.js";
import { compareVersions, parseVersion } from "./versions.js";

/** In one folder `package-lock.json` is tried before `pnpm-lock.yaml`. */
const NPM_LOCKFILES = ["package-lock.json", "pnpm-lock.yaml"] as const;

const NUGET_LOCKFILE = "packages.lock.json";

type ResolveOptions = {
  tree: RefTree;
  /** The manifests the source matched, and what they declare. */
  files: string[];
  declared: Declaration[];
  isWatched: (name: string) => boolean;
};

/**
 * Versions the lockfiles paired with the manifests resolve, the lockfiles that were read, and the declared
 * versions they replace: one `getReplacedKey` per manifest and package the manifest's own lockfile resolved.
 */
type Resolved = { declarations: Declaration[]; lockfiles: string[]; replaced: Set<string> };

/** The key of the versions one manifest declares for one package; NuGet names ignore case. */
export function getReplacedKey(manifest: string, ecosystem: Ecosystem, name: string): string {
  return `${manifest}\0${getPackageKey(ecosystem, name)}`;
}

function getFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

const joinPath = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);

function toDeclaration(
  ecosystem: Ecosystem,
  path: string,
  locked: LockedVersion,
  resolution: Resolution,
): Declaration {
  return { ecosystem, name: locked.name, version: locked.version, path, line: locked.line, resolution };
}

async function readText(tree: RefTree, path: string): Promise<Result<string | null>> {
  const text = await tree.readFile(path);
  return text.ok ? text : err(`cannot read ${path} at ${tree.ref}: ${text.error}`);
}

/**
 * Pairs every `package.json` with the nearest `package-lock.json` or `pnpm-lock.yaml` in its folder or above that
 * installs it (npm and pnpm workspaces keep one lockfile at the root), and resolves its direct dependencies there.
 */
export async function resolveNpm(options: ResolveOptions): Promise<Result<Resolved>> {
  const loaded = new Map<string, NpmLockfile | null>();
  const load = async (path: string): Promise<Result<NpmLockfile | null>> => {
    const cached = loaded.get(path);
    if (cached !== undefined) return ok(cached);
    const text = await readText(options.tree, path);
    if (!text.ok) return text;
    if (text.value === null) {
      loaded.set(path, null);
      return ok(null);
    }
    const read = path.endsWith(".yaml")
      ? readPnpmLock(text.value, path, options.isWatched)
      : readPackageLock(text.value, path, options.isWatched);
    if (!read.ok) return err(`at ${options.tree.ref}: ${read.error}`);
    loaded.set(path, read.value);
    return read;
  };
  const declarations: Declaration[] = [];
  const replaced = new Set<string>();
  const used = new Set<string>();
  for (const manifest of options.files) {
    const folder = getFolder(manifest);
    const paired = await findNpmLockfile(folder, load);
    if (!paired.ok) return paired;
    if (paired.value === null) continue;
    const { path, lockfile, importer } = paired.value;
    used.add(path);
    for (const declaration of options.declared) {
      if (declaration.path !== manifest) continue;
      const locked = lockfile.resolveDirect(importer, declaration.name);
      if (locked === undefined) continue;
      declarations.push({ ...toDeclaration("npm", path, locked, "lockfile"), manifest });
      if (!isAboveLocked(declaration, [locked.version])) {
        replaced.add(getReplacedKey(manifest, "npm", declaration.name));
      }
    }
  }
  const lockfiles = [...used].sort();
  for (const path of lockfiles) {
    const lockfile = loaded.get(path) as NpmLockfile;
    declarations.push(...lockfile.watched.map((locked) => toDeclaration("npm", path, locked, "transitive")));
  }
  return ok({ declarations, lockfiles, replaced });
}

/** Whether the manifest asks for a version above every one its lockfile holds for the package. */
function isAboveLocked(declaration: Declaration, locked: readonly string[]): boolean {
  if (declaration.unresolved !== undefined) return false;
  const wanted = parseVersion(declaration.version);
  const held = locked.map(parseVersion);
  return wanted !== null && held.every((version) => version !== null && compareVersions(wanted, version) > 0);
}

type PairedNpmLockfile = { path: string; lockfile: NpmLockfile; importer: string };

/** Walks up from the manifest folder; the first folder holding a lockfile decides, even when it does not install it. */
async function findNpmLockfile(
  folder: string,
  load: (path: string) => Promise<Result<NpmLockfile | null>>,
): Promise<Result<PairedNpmLockfile | null>> {
  let current = folder;
  for (;;) {
    const importer = current === folder ? "" : folder.slice(current === "" ? 0 : current.length + 1);
    let found = false;
    for (const name of NPM_LOCKFILES) {
      const path = joinPath(current, name);
      const lockfile = await load(path);
      if (!lockfile.ok) return lockfile;
      if (lockfile.value === null) continue;
      found = true;
      if (lockfile.value.hasImporter(importer)) return ok({ path, lockfile: lockfile.value, importer });
    }
    if (found || current === "") return ok(null);
    current = getFolder(current);
  }
}

/**
 * Reads the `packages.lock.json` in the folder of every matched MSBuild file. It locks the project of that
 * folder, so it replaces the versions the files of that folder declare, not those of another project.
 */
export async function resolveNuget(options: ResolveOptions): Promise<Result<Resolved>> {
  const declarations: Declaration[] = [];
  const lockfiles: string[] = [];
  const replaced = new Set<string>();
  const paths = [...new Set(options.files.map((file) => joinPath(getFolder(file), NUGET_LOCKFILE)))].sort();
  for (const path of paths) {
    const text = await readText(options.tree, path);
    if (!text.ok) return text;
    if (text.value === null) continue;
    const read = readNugetLock(text.value, path, options.isWatched);
    if (!read.ok) return err(`at ${options.tree.ref}: ${read.error}`);
    lockfiles.push(path);
    declarations.push(...read.value.direct.map((locked) => toDeclaration("nuget", path, locked, "lockfile")));
    const manifests = options.files.filter((file) => getFolder(file) === getFolder(path));
    for (const manifest of manifests) {
      for (const { name } of read.value.direct) {
        // A project may lock one version per target framework.
        const key = getReplacedKey(manifest, "nuget", name);
        const held = read.value.direct.filter(
          (locked) => getReplacedKey(manifest, "nuget", locked.name) === key,
        );
        const isStale = options.declared.some(
          (declaration) =>
            getReplacedKey(declaration.path, "nuget", declaration.name) === key &&
            isAboveLocked(
              declaration,
              held.map((locked) => locked.version),
            ),
        );
        if (!isStale) replaced.add(key);
      }
    }
    declarations.push(
      ...read.value.watched.map((locked) => toDeclaration("nuget", path, locked, "transitive")),
    );
  }
  return ok({ declarations, lockfiles, replaced });
}

/**
 * The resolved versions, and the declared ones no lockfile replaced: a range in a manifest says least what runs
 * once its own lockfile pins it. A manifest without a lockfile, or one whose lockfile does not resolve the
 * package, keeps its declared version, so an upgrade there is not hidden by the lockfile of another project. So
 * does one that asks for more than its lockfile holds: the lockfile is stale, and an unlocked restore ships the
 * declared version.
 */
export function preferResolved(
  declared: Declaration[],
  resolved: Pick<Resolved, "declarations" | "replaced">,
): Declaration[] {
  return [
    ...declared.filter(
      ({ path, ecosystem, name }) => !resolved.replaced.has(getReplacedKey(path, ecosystem, name)),
    ),
    ...resolved.declarations,
  ];
}
