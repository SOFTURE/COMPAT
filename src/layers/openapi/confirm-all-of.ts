import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isLoweredBreaking } from "./classify.js";
import { type OasdiffChange, runOasdiffChangelog } from "./oasdiff.js";

const BREAKING_LEVEL = 3;
const YAML_CLOSED_OBJECT = /^([ \t]*)additionalProperties:[ \t]*false[ \t]*(?:#.*)?$/gm;

type Changelog = Omit<Parameters<typeof runOasdiffChangelog>[0], "isFlattened">;

const getOperationKey = (change: OasdiffChange) => `${change.operation ?? ""} ${change.path ?? ""}`;

/**
 * Whether a change that oasdiff lowered inside an `allOf` is a real break. oasdiff compares both specs once more
 * with every `allOf` merged: moving a property to a base class or wrapping a reference then shows no difference,
 * while a break is still there for the same operation. When the merged specs cannot be compared, every such change
 * counts as a break.
 */
export async function confirmLoweredChanges(
  changes: OasdiffChange[],
  changelog: Changelog,
): Promise<(change: OasdiffChange) => boolean> {
  if (!changes.some(isLoweredBreaking)) return () => false;
  const copies: string[] = [];
  try {
    const baseFile = await writeOpenCopy(changelog.baseFile, copies);
    const revisionFile = await writeOpenCopy(changelog.revisionFile, copies);
    const merged = await runOasdiffChangelog({ ...changelog, baseFile, revisionFile, isFlattened: true });
    if (!merged.ok) return () => true;
    const broken = new Set(
      merged.value.filter((change) => change.level === BREAKING_LEVEL).map(getOperationKey),
    );
    return (change) => broken.has(getOperationKey(change));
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
