import { posix } from "node:path";
import type { RefTree } from "../../git/ref-tree.js";
import type { Side } from "../../model/finding.js";
import { ok, type Result } from "../../result.js";
import { describeUnmatchedBase, findMovedFiles, listGoneFiles, listSome } from "../moved-files.js";
import type { ContractSource } from "./config.js";
import { parseContracts } from "./parse-contracts.js";

/** The files of the base that a source without one there is compared with, and what the report says about it. */
type MovedContracts = { paths: string[]; notes: string[] };

const isCsharp = (path: string) => path.toLowerCase().endsWith(".cs");

/** The names of the types and enums that a file declares, without their namespace. */
async function readTypeNames(tree: RefTree, path: string): Promise<Result<Set<string>>> {
  const text = await tree.readFile(path);
  if (!text.ok) return text;
  const { types, enums } = parseContracts(text.value ?? "");
  return ok(new Set([...types, ...enums].map(({ fullName }) => fullName.split(/[.+]/).at(-1) as string)));
}

/**
 * The files that moved, by path at the revision: of the same name, and with a type in common, because every project may
 * have a `GlobalUsings.cs` or a `Constants.cs`.
 */
async function pairContracts(
  added: string[],
  gone: string[],
  sides: Record<Side, RefTree>,
): Promise<Result<Map<string, string>>> {
  const pairs = new Map<string, string>();
  for (const [path, from] of findMovedFiles(added, gone)) {
    const [before, after] = await Promise.all([
      readTypeNames(sides.base, from),
      readTypeNames(sides.revision, path),
    ]);
    if (!before.ok) return before;
    if (!after.ok) return after;
    if ([...before.value].some((name) => after.value.has(name))) pairs.set(path, from);
  }
  return ok(pairs);
}

/**
 * By name, the sources whose folder the revision moved: their globs match nothing at the base, and files with the same
 * name and types are gone from the revision. When a whole folder is gone, its other files belong to the source too, so a
 * message that was dropped or renamed with the move is compared. Each file of the base counts for one source only.
 */
export async function findMovedContracts(
  sources: readonly ContractSource[],
  sides: Record<Side, RefTree>,
): Promise<Result<Map<string, MovedContracts>>> {
  const found = new Map<string, MovedContracts>();
  const claimed = new Set<string>();
  const added = new Map<string, string[]>();
  for (const { name, files } of sources) {
    const [atBase, atRevision] = await Promise.all([
      sides.base.listFiles(files),
      sides.revision.listFiles(files),
    ]);
    if (!atBase.ok) return atBase;
    if (!atRevision.ok) return atRevision;
    for (const path of atBase.value) claimed.add(path);
    const paths = atRevision.value.filter(isCsharp);
    if (atBase.value.length === 0 && paths.length > 0) added.set(name, paths);
  }
  if (added.size === 0) return ok(found);
  const [gone, kept] = await Promise.all([listGoneFiles(sides), sides.revision.listFiles("**")]);
  if (!gone.ok) return gone;
  if (!kept.ok) return kept;
  const keptFolders = new Set(kept.value.filter(isCsharp).map(posix.dirname));
  for (const { name, files } of sources) {
    const paths = added.get(name);
    if (paths === undefined) continue;
    const label = `source "${name}"`;
    const candidates = gone.value.filter((path) => isCsharp(path) && !claimed.has(path));
    const paired = await pairContracts(paths, candidates, sides);
    if (!paired.ok) return paired;
    const moved = paired.value;
    if (moved.size === 0) {
      const notes = await describeUnmatchedBase(sides, { label, globs: files });
      if (!notes.ok) return notes;
      found.set(name, { paths: [], notes: notes.value });
      continue;
    }
    const folders = new Set([...moved.values()].map(posix.dirname).filter((path) => !keptFolders.has(path)));
    const own = new Set([
      ...moved.values(),
      ...candidates.filter((path) => folders.has(posix.dirname(path))),
    ]);
    for (const path of own) claimed.add(path);
    const names = new Set([...own].map((path) => posix.basename(path)));
    const unpaired = paths.filter((path) => !moved.has(path) && !names.has(posix.basename(path)));
    const pairs = [...moved].map(([path, from]) => `${path} with ${from}`);
    found.set(name, {
      paths: [...own].sort(),
      notes: [
        `${label}: the base holds no file of it, so the files that the revision moved are compared: ${listSome(pairs)}`,
        ...(unpaired.length === 0
          ? []
          : [
              `${label}: ${listSome(unpaired)} is compared with no file of the base; if it moved too, list the old globs beside the new ones, so that both refs are read`,
            ]),
      ],
    });
  }
  return ok(found);
}
