import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { err, ok, type Result } from "../../result.js";
import { type AddedMember, type AlignedSchemas, alignSchemas } from "./align-schemas.js";
import { isLoweredBreaking } from "./classify.js";
import { type OasdiffChange, runOasdiffChangelog } from "./oasdiff.js";
import { parseSchemaDocument } from "./schema-document.js";

type Changelog = Omit<Parameters<typeof runOasdiffChangelog>[0], "isFlattened">;

type SpecComparison = {
  changes: OasdiffChange[];
  /** Whether one of the changes is a break; `undefined` when oasdiff's own level counts. */
  isBreak(change: OasdiffChange): boolean | undefined;
  notes: string[];
};

type Specs = { base: string; revision: string };

const BREAKING_LEVEL = 3;
/** Merging drops a `nullable: true` that stands beside the `allOf`, so the merged specs say nothing about these. */
const NULLABILITY_CHANGE = /-became-(?:not-)?nullable$/;
/** What a property leaves behind when it moves between a type and its base class, or when a type is wrapped. */
const MOVED_IN_ALL_OF =
  /^(?:response-required-property-removed|new-required-request-property)$|-all-of-(?:added|removed)$/;
const MEMBER_ADDED = /^response-.*(?:one|any)-of-added$/;
/** Harmless for a client, and listed by the first run as a new or removed key of the discriminator. */
const HARMLESS_MEMBER_CHANGE = /^(?:request-.*-(?:one|any)-of-added|response-.*-(?:one|any)-of-removed)$/;
/** The branches in the path of a change: `oneOf[#/components/schemas/Dog]/allOf[subschema #2]/`. */
const COMPOSITION_SEGMENT = /(?:oneOf|anyOf|allOf)\[[^\]]*\]\//g;
const YAML_MAPPING = /^[ \t]*["']?discriminator["']?[ \t]*:.*(?:\r?\n[ \t]+.*){0,3}?\r?\n?.*\bmapping\b/m;
const YAML_CLOSED_OBJECT = /(?<![\w-])["']?additionalProperties["']?[ \t]*:[ \t]*false\b[ \t]*,?/gi;

/**
 * Compares two specs with oasdiff and settles what it cannot judge. oasdiff matches the types of a `oneOf` by name,
 * does not follow a discriminator, and calls a property gone that only moved between a type and its base class. So the
 * specs are compared up to three times: as they are, which gives the changes and their lines; with aligned schemas
 * (`alignSchemas`), which adds what the first run missed; and, when a break is in doubt, with every `allOf` merged
 * as well, which tells whether the request or response still breaks.
 */
export async function compareSpecs(changelog: Changelog): Promise<Result<SpecComparison>> {
  const written = await runOasdiffChangelog(changelog);
  if (!written.ok) return written;
  let specs: Specs = {
    base: await readFile(changelog.baseFile, "utf8"),
    revision: await readFile(changelog.revisionFile, "utf8"),
  };
  const [base, revision] = [parseSchemaDocument(specs.base), parseSchemaDocument(specs.revision)];
  const notes =
    base === undefined && YAML_MAPPING.test(specs.base) && YAML_MAPPING.test(specs.revision)
      ? ["types named only in a discriminator mapping were not compared (YAML spec)"]
      : [];
  const { aligned, unmatched } =
    base && revision ? alignSchemas(base, revision) : { aligned: undefined, unmatched: [] };
  if (unmatched.length > 0) {
    notes.push(`types derived from ${unmatched.join(", ")} were not compared: only one spec names them`);
  }
  let found: OasdiffChange[] = [];
  if (aligned !== undefined) {
    specs = { base: JSON.stringify(aligned.base), revision: JSON.stringify(aligned.revision) };
    const compared = await runOnCopies(changelog, specs);
    if (!compared.ok) return err(`aligned schemas: ${compared.error}`);
    found = compared.value;
  }

  const added = aligned === undefined ? [] : listAddedChanges(written.value, found, aligned);
  const changes = [...written.value, ...added.map(({ change }) => change)];
  const isInDoubt = createDoubt(specs, found, aligned);
  const inDoubt = new Set(changes.filter(isInDoubt));
  const isMergeNeeded = [...inDoubt].some((change) => !NULLABILITY_CHANGE.test(change.id));
  const broken = isMergeNeeded ? await findMergedBreaks(changelog, specs, aligned) : new Set<string>();
  const kinds = new Map(added.map(({ change, kind }) => [change, kind]));
  return ok({
    changes,
    isBreak(change) {
      const kind = kinds.get(change);
      if (kind !== undefined) return kind === "new-key";
      if (!inDoubt.has(change)) return undefined;
      // Specs that cannot be merged prove nothing, so the change stays a break.
      return broken === null || NULLABILITY_CHANGE.test(change.id) || broken.has(getKey(change));
    },
    notes,
  });
}

/** The operation and the side of it (request or response) that a change belongs to. */
function getKey(change: OasdiffChange): string {
  const direction = /(?:^|-)(request|response)-/.exec(change.id)?.[1] ?? "";
  return `${change.operation ?? ""} ${change.path ?? ""} ${direction}`;
}

/** What makes two changes the same one, `text` being the change's own with the names of the specs. */
const getIdentity = (change: OasdiffChange, text: string) =>
  [change.id, change.operation, change.path, text].join("\n");

/**
 * Whether the merged specs have to say if a change is a break: oasdiff lowered it, a property may only have moved
 * between a type and its base class, or the aligned schemas do not show the change (`found` is what they show).
 */
function createDoubt(
  specs: Specs,
  found: OasdiffChange[],
  aligned: AlignedSchemas | undefined,
): (change: OasdiffChange) => boolean {
  const hasAllOf = specs.base.includes("allOf") || specs.revision.includes("allOf");
  const shown = new Set(
    found.map((change) => getIdentity(change, aligned?.restoreNames(change.text) ?? change.text)),
  );
  return (change) => {
    if (isLoweredBreaking(change)) return true;
    if (change.level !== BREAKING_LEVEL) return false;
    if (hasAllOf && MOVED_IN_ALL_OF.test(change.id)) return true;
    return aligned !== undefined && !shown.has(getIdentity(change, change.text));
  };
}

type AddedChange = { change: OasdiffChange; kind: AddedMember | undefined };

/**
 * The changes only the aligned schemas show, with the names of the specs. The same change found through a base type,
 * or through a `oneOf` that the spec writes, is in the first run already.
 */
function listAddedChanges(
  written: OasdiffChange[],
  found: OasdiffChange[],
  aligned: AlignedSchemas,
): AddedChange[] {
  const getPlace = (change: OasdiffChange, text: string) =>
    getIdentity(change, text.replace(COMPOSITION_SEGMENT, ""));
  const known = new Set(written.map((change) => getPlace(change, change.text)));
  const added = new Map<string, AddedChange>();
  for (const change of found) {
    const text = aligned.restoreNames(change.text);
    if (change.operation === undefined || HARMLESS_MEMBER_CHANGE.test(change.id)) continue;
    if (known.has(getPlace(change, text))) continue;
    const kind = MEMBER_ADDED.test(change.id) ? aligned.classifyAdded(change.text) : undefined;
    // The lines of a temporary copy say nothing about the spec.
    const { baseSource: _base, revisionSource: _revision, ...rest } = change;
    added.set(getIdentity(change, text), { change: { ...rest, text } as OasdiffChange, kind });
  }
  return [...added.values()];
}

/**
 * The requests and responses that break with every `allOf` merged, or `null` when the merged specs cannot be
 * compared. A type that is new under a base type is an ordinary extension, not a break.
 */
async function findMergedBreaks(
  changelog: Changelog,
  specs: Specs,
  aligned: AlignedSchemas | undefined,
): Promise<Set<string> | null> {
  const opened = { base: openObjects(specs.base), revision: openObjects(specs.revision) };
  const merged = await runOnCopies({ ...changelog, isFlattened: true }, opened);
  if (!merged.ok) return null;
  const breaks = merged.value.filter(
    (change) =>
      change.level === BREAKING_LEVEL &&
      !(MEMBER_ADDED.test(change.id) && aligned?.classifyAdded(change.text) === "new-type"),
  );
  return new Set(breaks.map(getKey));
}

/**
 * Runs oasdiff on temporary copies next to the specs, so that their relative references still work. The folder holds
 * the files of a ref, so a copy gets a name no ref can know and is only ever created, never written over what is there.
 */
async function runOnCopies(
  changelog: Parameters<typeof runOasdiffChangelog>[0],
  specs: Specs,
): Promise<Result<OasdiffChange[]>> {
  const toCopy = (file: string, side: string) =>
    join(dirname(file), `.softure-compat-${side}-${randomUUID()}-${basename(file)}`);
  const baseFile = toCopy(changelog.baseFile, "base");
  const revisionFile = toCopy(changelog.revisionFile, "revision");
  try {
    await writeFile(baseFile, specs.base, { flag: "wx" });
    await writeFile(revisionFile, specs.revision, { flag: "wx" });
    return await runOasdiffChangelog({ ...changelog, baseFile, revisionFile });
  } finally {
    await Promise.all([baseFile, revisionFile].map((file) => rm(file, { force: true })));
  }
}

/**
 * A spec without `additionalProperties: false`: NSwag writes it on every branch, and merged branches that each
 * forbid the properties of the others are empty.
 */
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
