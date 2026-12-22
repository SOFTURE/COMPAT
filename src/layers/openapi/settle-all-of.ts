import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isLoweredBreaking } from "./classify.js";
import { type OasdiffChange, runOasdiffChangelog } from "./oasdiff.js";

const BREAKING_LEVEL = 3;
const YAML_CLOSED_OBJECT =
  /^[ \t]*["']?additionalProperties["']?[ \t]*:[ \t]*(?:false|False|FALSE)[ \t]*(?:#.*)?$/gm;
/** Merging drops a `nullable: true` that stands beside the `allOf`, so the merged specs say nothing about these. */
const NULLABILITY_CHANGE = /-became-(?:not-)?nullable$/;
/** Adding or removing an `allOf` wrapper moves the properties below it, which oasdiff reports as these errors. */
const WRAPPER_CHANGE = /-all-of-(?:added|removed)(?:-annotation-only)?$/;
const MOVED_BY_WRAPPER =
  /^(?:response-required-property-removed|new-required-request-property)$|-all-of-(?:added|removed)$/;

type Changelog = Omit<Parameters<typeof runOasdiffChangelog>[0], "isFlattened">;

/** The operation and the side of it (request or response) that a change belongs to. */
function getChangeKey(change: OasdiffChange): string {
  const direction = /(?:^|-)(request|response)-/.exec(change.id)?.[1] ?? "";
  return `${change.operation ?? ""} ${change.path ?? ""} ${direction}`;
}

/** Whether the merged specs have to say if the change is a break: oasdiff lowered it, or it may only have moved. */
function createDoubt(changes: OasdiffChange[]): (change: OasdiffChange) => boolean {
  const wrapped = new Set(changes.filter((change) => WRAPPER_CHANGE.test(change.id)).map(getChangeKey));
  return (change) =>
    isLoweredBreaking(change) ||
    (change.level === BREAKING_LEVEL &&
      MOVED_BY_WRAPPER.test(change.id) &&
      wrapped.has(getChangeKey(change)));
}

/**
 * Settles the changes oasdiff cannot judge because of an `allOf`: `true` for a real break, `false` for a change
 * that is none, `undefined` for every other change. oasdiff compares both specs once more with every `allOf`
 * merged: moving a property to a base class or wrapping a reference then shows no difference, while a break is
 * still there for the same request or response. When the merged specs cannot be compared, it counts as a break.
 */
export async function settleAllOfChanges(
  changes: OasdiffChange[],
  changelog: Changelog,
): Promise<(change: OasdiffChange) => boolean | undefined> {
  const isInDoubt = createDoubt(changes);
  const isMergeNeeded = changes.some((change) => isInDoubt(change) && !NULLABILITY_CHANGE.test(change.id));
  const broken = isMergeNeeded ? await findMergedBreaks(changelog) : new Set<string>();
  return (change) => {
    if (!isInDoubt(change)) return undefined;
    return broken === null || NULLABILITY_CHANGE.test(change.id) || broken.has(getChangeKey(change));
  };
}

/** The requests and responses that break with every `allOf` merged, or `null` when the merged specs cannot be compared. */
async function findMergedBreaks(changelog: Changelog): Promise<Set<string> | null> {
  const copies: string[] = [];
  try {
    const baseFile = await writeOpenCopy(changelog.baseFile, copies);
    const revisionFile = await writeOpenCopy(changelog.revisionFile, copies);
    const merged = await runOasdiffChangelog({ ...changelog, baseFile, revisionFile, isFlattened: true });
    if (!merged.ok) return null;
    return new Set(merged.value.filter((change) => change.level === BREAKING_LEVEL).map(getChangeKey));
  } finally {
    await Promise.all(copies.map((copy) => rm(copy, { force: true })));
  }
}

/**
 * Copies a spec without `additionalProperties: false`, next to the original so its relative references still work.
 * NSwag writes it on every branch, and merged branches that each forbid the properties of the others are empty.
 */
async function writeOpenCopy(file: string, copies: string[]): Promise<string> {
  const copy = join(dirname(file), `.softure-compat-merged-${copies.length}-${basename(file)}`);
  copies.push(copy);
  await writeFile(copy, openObjects(await readFile(file, "utf8")), "utf8");
  return copy;
}

function openObjects(text: string): string {
  try {
    return JSON.stringify(
      JSON.parse(text.replace(/^\uFEFF/, ""), (key: string, value: unknown) =>
        key === "additionalProperties" && value === false ? undefined : value,
      ),
    );
  } catch {
    return text.replace(YAML_CLOSED_OBJECT, "");
  }
}
