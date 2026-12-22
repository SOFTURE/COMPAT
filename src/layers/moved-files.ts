import { posix } from "node:path";
import type { RefTree } from "../git/ref-tree.js";
import { ok, type Result } from "../result.js";

type Trees = { base: RefTree; revision: RefTree };

const MAX_LISTED = 3;

/** Paths of the base that the revision does not have. */
export async function listGoneFiles({ base, revision }: Trees): Promise<Result<string[]>> {
  const [atBase, atRevision] = await Promise.all([base.listFiles("**"), revision.listFiles("**")]);
  if (!atBase.ok) return atBase;
  if (!atRevision.ok) return atRevision;
  const kept = new Set(atRevision.value);
  return ok(atBase.value.filter((path) => !kept.has(path)));
}

/** How many parts two paths share from their end: 2 for `src/Old/Orders/Paid.cs` and `src/New/Orders/Paid.cs`. */
export function countSharedEnd(path: string, other: string): number {
  const others = other.split("/").reverse();
  const parts = path.split("/").reverse();
  const end = parts.findIndex((part, index) => part !== others[index]);
  return end === -1 ? parts.length : end;
}

/**
 * The base file that the revision moved to `path`: one of the same name that the revision no longer has. Of several,
 * the one whose folders match best; `null` when none or no single one does.
 */
function findMovedFile(path: string, gone: readonly string[]): string | null {
  const candidates = gone
    .map((candidate) => ({ candidate, score: countSharedEnd(path, candidate) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  const [best, second] = candidates;
  return best === undefined || best.score === second?.score ? null : best.candidate;
}

/** By path at the revision, the old path among `gone` of every file of `added` that was moved. */
export function findMovedFiles(added: readonly string[], gone: readonly string[]): Map<string, string> {
  const moved = new Map<string, string>();
  for (const path of added) {
    const from = findMovedFile(path, gone);
    if (from !== null) moved.set(path, from);
  }
  return moved;
}

/** The first few of `items`, and how many more there are. */
export function listSome(items: readonly string[]): string {
  const more = items.length > MAX_LISTED ? `, +${items.length - MAX_LISTED} more` : "";
  return `${items.slice(0, MAX_LISTED).join(", ")}${more}`;
}

const getKind = (path: string) => posix.extname(path) || posix.basename(path);

/**
 * A note for a source whose files the revision may have moved: `globs` match nothing at the base, and files of that
 * kind are gone from the revision. Without it, "everything is new" would read as a comparison that found nothing.
 */
export async function describeUnmatchedBase(
  trees: Trees,
  { label, globs, remedy }: { label: string; globs: string | string[]; remedy?: string },
): Promise<Result<string[]>> {
  const [atBase, atRevision] = await Promise.all([
    trees.base.listFiles(globs),
    trees.revision.listFiles(globs),
  ]);
  if (!atBase.ok) return atBase;
  if (!atRevision.ok) return atRevision;
  if (atBase.value.length > 0 || atRevision.value.length === 0) return ok([]);
  const gone = await listGoneFiles(trees);
  if (!gone.ok) return gone;
  const names = new Set(atRevision.value.map((path) => posix.basename(path)));
  const kinds = new Set(atRevision.value.map(getKind));
  const sameName = gone.value.filter((path) => names.has(posix.basename(path)));
  const candidates = sameName.length > 0 ? sameName : gone.value.filter((path) => kinds.has(getKind(path)));
  if (candidates.length === 0) return ok([]);
  return ok([
    `${label}: the base holds no file of it, so everything in it counts as new; the revision no longer has ${listSome(candidates)}: ` +
      `if its files moved, ${remedy ?? "list the old globs beside the new ones, so that both refs are read"}`,
  ]);
}
