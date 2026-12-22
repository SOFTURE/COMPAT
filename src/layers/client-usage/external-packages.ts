import type { RefTree } from "../../git/ref-tree.js";
import { ok, type Result } from "../../result.js";
import { isRecord, parseJson } from "../dependencies/lockfile.js";
import { isPunctuation, type Scan } from "./read-typescript-client.js";

const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/** Versions that point into the repository, so the package is the client's own code. */
const LOCAL_VERSION = /^(?:workspace|file|link|portal):/;
/** Specifiers of the client's own files: relative, absolute, or through the usual path aliases. */
const OWN_SPECIFIER = /^(?:[./~#]|@\/)/;

/**
 * The packages the manifests of one ref install from a registry. `undefined` when no manifest can be read: then
 * nothing tells a package from a path alias.
 */
export async function readInstalledPackages(tree: RefTree): Promise<Result<Set<string> | undefined>> {
  const listed = await tree.listFiles(["**/package.json"]);
  if (!listed.ok) return listed;
  const paths = listed.value.filter((path) => !path.split("/").includes("node_modules"));
  const installed = new Set<string>();
  const local = new Set<string>();
  for (const path of paths) {
    const text = await tree.readFile(path);
    if (!text.ok) return text;
    const parsed = parseJson(text.value ?? "", path);
    if (!parsed.ok || !isRecord(parsed.value)) return ok(undefined);
    if (typeof parsed.value.name === "string") local.add(parsed.value.name);
    for (const section of SECTIONS) {
      const entries = parsed.value[section];
      if (!isRecord(entries)) continue;
      for (const [name, version] of Object.entries(entries)) {
        if (typeof version === "string" && !LOCAL_VERSION.test(version)) installed.add(name);
      }
    }
  }
  if (paths.length === 0) return ok(undefined);
  for (const name of local) installed.delete(name);
  return ok(installed);
}

/** Whether an import of `specifier` leaves the client's own code; without `installed` any bare name does. */
function isExternal(specifier: string, installed: ReadonlySet<string> | undefined): boolean {
  if (OWN_SPECIFIER.test(specifier)) return false;
  if (installed === undefined) return true;
  const name = specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
  return installed.has(name) || installed.has(`@types/${name.replace(/^@/, "").replace("/", "__")}`);
}

/**
 * The names a file binds (`import`) or passes on (`export ... from`) from packages outside the client's code. No
 * declaration the reader knows is theirs, even one of the same name.
 */
export function readExternalNames(
  s: Scan,
  installed: ReadonlySet<string> | undefined,
): { imported: Set<string>; exported: Set<string> } {
  const names = { imported: new Set<string>(), exported: new Set<string>() };
  for (let index = 0; index < s.tokens.length; index++) {
    const keyword = s.tokens[index];
    if (keyword?.kind !== "identifier" || !["import", "export"].includes(keyword.text)) continue;
    const found: string[] = [];
    let cursor = index + 1;
    for (; cursor < s.tokens.length; cursor++) {
      const token = s.tokens[cursor];
      if (token?.kind === "identifier") {
        const next = s.tokens[cursor + 1];
        if (token.text === "from" && next?.kind === "string") break;
        // `User as Account` binds `Account`.
        if (next?.kind !== "identifier" || next.text !== "as") found.push(token.text);
      } else if (!["{", "}", ",", "*"].some((text) => isPunctuation(token, text))) break;
    }
    const specifier = s.tokens[cursor + 1];
    if (s.tokens[cursor]?.text !== "from" || specifier?.kind !== "string") continue;
    if (!isExternal(specifier.text, installed)) continue;
    const target = keyword.text === "import" ? names.imported : names.exported;
    for (const name of found) target.add(name);
  }
  return names;
}
