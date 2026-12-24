import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Side } from "../model/finding.js";
import { getTailLines, runProcess } from "../process/run-process.js";
import { err, ok, type Result } from "../result.js";
import { globToRegExp } from "./glob.js";

/**
 * One commit of the repository. Every path is relative to the repository root, even when the
 * check was started from a subdirectory.
 */
export type RefTree = {
  side: Side;
  ref: string;
  commit: string;
  /** Repository-relative paths of files at this commit matching any of the globs, sorted. */
  listFiles(globs: string | string[]): Promise<Result<string[]>>;
  /**
   * File content at this commit, or `null` when the file does not exist there. Decoded by its BOM
   * (UTF-8, UTF-16LE, UTF-16BE, BOM removed) and as UTF-8 without one.
   */
  readFile(path: string): Promise<Result<string | null>>;
  /** A directory holding every tracked file of this commit; created once per run. */
  materialize(): Promise<Result<string>>;
};

type OpenRefTreeOptions = {
  repoDir: string;
  ref: string;
  side: Side;
  tempRoot: string;
  /** The name findings show for this tree; defaults to `ref` (a resolver opens by commit, labels by tag). */
  label?: string;
};

const GIT_TIMEOUT_MS = 600_000;

/** Decodes file bytes by their BOM; text without a BOM is read as UTF-8. */
export function decodeText(bytes: Buffer): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString("utf8");
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  return bytes.toString("utf8");
}

type RunGitOptions = { env?: NodeJS.ProcessEnv; stdoutEncoding?: "utf8" | "latin1" };

async function runGit(repoDir: string, args: string[], options: RunGitOptions = {}): Promise<Result<string>> {
  const result = await runProcess({
    command: "git",
    args,
    cwd: repoDir,
    env: options.env ?? process.env,
    timeoutMs: GIT_TIMEOUT_MS,
    stdoutEncoding: options.stdoutEncoding ?? "utf8",
  });
  if (!result.ok) {
    return err(
      result.error.kind === "spawn-failed" ? `git could not start (${result.error.code})` : "git timed out",
    );
  }
  if (result.value.exitCode !== 0) {
    return err(getTailLines(result.value.stderr, 5) || `git ${args[0]} exited ${result.value.exitCode}`);
  }
  return ok(result.value.stdout);
}

async function resolveCommit(repoDir: string, ref: string): Promise<Result<string>> {
  const result = await runGit(repoDir, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  if (!result.ok || result.value.trim() === "") {
    return err(`git ref "${ref}" does not resolve to a commit in ${repoDir}`);
  }
  return ok(result.value.trim());
}

/** Paths of the files in `git ls-tree -z` output; a submodule (type `commit`) has no content here to read. */
function listBlobPaths(output: string): string[] {
  return output.split("\0").flatMap((entry) => {
    const [attributes = "", path] = entry.split(/\t(.*)/s);
    return path !== undefined && attributes.split(" ")[1] === "blob" ? [path] : [];
  });
}

/** The root of the working tree that contains `dir`. */
export async function resolveRepoRoot(dir: string): Promise<Result<string>> {
  const result = await runGit(dir, ["rev-parse", "--show-toplevel"]);
  if (!result.ok && !/not a git repository/i.test(result.error)) {
    // For example "detected dubious ownership", whose text names the remedy.
    return err(`git cannot read the repository at ${dir}: ${result.error}`);
  }
  if (!result.ok || result.value.trim() === "") return err(`${dir} is not inside a git repository`);
  return ok(result.value.trim());
}

export async function openRefTree(options: OpenRefTreeOptions): Promise<Result<RefTree>> {
  const root = await resolveRepoRoot(options.repoDir);
  if (!root.ok) return root;
  const repoDir = root.value;
  const commit = await resolveCommit(repoDir, options.ref);
  if (!commit.ok) return commit;
  const { side, tempRoot } = options;
  const ref = options.label ?? options.ref;
  let allFiles: Promise<Result<Set<string>>> | undefined;
  let materialized: Promise<Result<string>> | undefined;
  const contents = new Map<string, Promise<Result<string | null>>>();

  const listAllFiles = (): Promise<Result<Set<string>>> => {
    // `--full-tree` keeps paths relative to the repository root whatever the cwd.
    allFiles ??= runGit(repoDir, ["ls-tree", "-r", "-z", "--full-tree", commit.value]).then((result) =>
      result.ok ? ok(new Set(listBlobPaths(result.value))) : err(`git ls-tree failed: ${result.error}`),
    );
    return allFiles;
  };

  // A commit never changes, so each file is read from git once, however many layers and sources ask for it.
  const readBlob = async (path: string): Promise<Result<string | null>> => {
    const files = await listAllFiles();
    if (!files.ok) return files;
    if (!files.value.has(path)) return ok(null);
    // `latin1` keeps every byte, so the encoding is decided here from the BOM, not by the pipe.
    const content = await runGit(repoDir, ["cat-file", "blob", `${commit.value}:${path}`], {
      stdoutEncoding: "latin1",
    });
    if (!content.ok) return err(`cannot read ${path} at ${ref}: ${content.error}`);
    return ok(decodeText(Buffer.from(content.value, "latin1")));
  };

  const tree: RefTree = {
    side,
    ref,
    commit: commit.value,
    async listFiles(globs) {
      const files = await listAllFiles();
      if (!files.ok) return files;
      const patterns = (Array.isArray(globs) ? globs : [globs]).map(globToRegExp);
      return ok([...files.value].filter((path) => patterns.some((pattern) => pattern.test(path))).sort());
    },
    readFile(path) {
      let content = contents.get(path);
      if (content === undefined) {
        content = readBlob(path);
        contents.set(path, content);
      }
      return content;
    },
    materialize() {
      materialized ??= materializeTree(repoDir, commit.value, side, tempRoot);
      return materialized;
    },
  };
  return ok(tree);
}

async function materializeTree(
  repoDir: string,
  commit: string,
  side: Side,
  tempRoot: string,
): Promise<Result<string>> {
  // A temporary index keeps the consumer's index and working tree untouched, and unlike
  // `git archive` it ignores `export-ignore` attributes.
  const workDir = await mkdtemp(join(tempRoot, `${side}-`));
  const treeDir = join(workDir, "tree");
  await mkdir(treeDir);
  const env = { ...process.env, GIT_INDEX_FILE: join(workDir, "index") };
  const readTree = await runGit(repoDir, ["read-tree", commit], { env });
  if (!readTree.ok) return err(`cannot materialize ${commit}: ${readTree.error}`);
  const checkout = await runGit(repoDir, ["checkout-index", "-a", "-f", `--prefix=${treeDir}/`], {
    env,
  });
  if (!checkout.ok) return err(`cannot materialize ${commit}: ${checkout.error}`);
  await rm(join(workDir, "index"), { force: true });
  // The real path, so paths reported by tools (oasdiff) can be made relative to it even when
  // the temp dir sits behind a symlink, as on macOS.
  return ok(await realpath(treeDir));
}
