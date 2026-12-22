import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { err, ok, type Result } from "../../result.js";

type ResolvedPath = { status: "found"; path: string } | { status: "absent" };

/**
 * Resolves a repository-relative path inside a materialized tree and refuses anything that
 * leaves it, including through a symlink. A path that does not exist is `absent` only when a file written to it would
 * land inside the tree.
 */
export async function resolveInsideTree(root: string, path: string): Promise<Result<ResolvedPath>> {
  if (isAbsolute(path) || path.split(/[\\/]/).includes("..")) {
    return err(`path "${path}" must stay inside the repository`);
  }
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = await realpath(root);
    realTarget = await realpath(join(root, path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolveMissing(root, path);
    return err(`cannot resolve "${path}" (${(error as NodeJS.ErrnoException).code})`);
  }
  const fromRoot = relative(realRoot, realTarget);
  if (fromRoot === "" || fromRoot.startsWith(`..${sep}`) || fromRoot === ".." || isAbsolute(fromRoot)) {
    return err(`path "${path}" resolves outside the repository`);
  }
  return ok({ status: "found", path: realTarget });
}

async function resolveMissing(root: string, path: string): Promise<Result<ResolvedPath>> {
  if (await isLink(join(root, path))) return err(`path "${path}" is a link to a file that does not exist`);
  const parent = dirname(path);
  if (parent === ".") return ok({ status: "absent" });
  const folder = await resolveInsideTree(root, parent);
  return folder.ok ? ok({ status: "absent" }) : folder;
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false; // Nothing there.
  }
}

/** A URL safe to print in a report: no user info and no query or fragment, which may carry tokens. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const hasSecrets =
      parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "";
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${hasSecrets ? " (redacted)" : ""}`;
  } catch {
    return "(invalid URL)";
  }
}
