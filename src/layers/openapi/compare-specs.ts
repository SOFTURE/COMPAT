import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { err, ok, type Result } from "../../result.js";
import { type AlignedSpecs, alignSpecs } from "./align-specs.js";
import { isLoweredBreaking } from "./classify.js";
import { convertToJson, type OasdiffChange, runOasdiffChangelog } from "./oasdiff.js";
import type { AddedType, Both } from "./pair-types.js";
import { parseSchemaDocument, type SchemaDocument } from "./schema-document.js";
import { findSpecDeclaration } from "./spec-document.js";

type Changelog = Parameters<typeof runOasdiffChangelog>[0];

type SpecComparison = {
  changes: OasdiffChange[];
  /** Whether one of the changes is a break; `undefined` when oasdiff's own level counts. */
  isBreak(change: OasdiffChange): boolean | undefined;
  notes: string[];
};

const BREAKING_LEVEL = 3;
const TYPE_ADDED = /^response-.*(?:one|any)-of-added$/;
/** The types in the path of a change: `oneOf[#/components/schemas/Dog]/allOf[subschema #2]/`. */
const COMPOSITION_SEGMENT = /(?:oneOf|anyOf|allOf)\[[^\]]*\]\//g;

const UNION_SEGMENT = /(?:oneOf|anyOf)\[/;

const isBreaking = (change: OasdiffChange) => change.level === BREAKING_LEVEL || isLoweredBreaking(change);

/**
 * Compares two specs with oasdiff, twice: as they are written, which gives what belongs to no operation and the lines
 * of a YAML spec, and with their types resolved and paired (`alignSpecs`), which tells what changed for a client. A
 * break of the first comparison is left out only when the second one read every schema of that request or response.
 */
export async function compareSpecs(changelog: Changelog): Promise<Result<SpecComparison>> {
  const written = await runOasdiffChangelog(changelog);
  if (!written.ok) return written;
  const aligned = await compareAligned(changelog);
  if (!aligned.ok) {
    return ok({
      changes: written.value,
      isBreak: (change) => (isLoweredBreaking(change) ? true : undefined),
      notes: [`types were compared by their schema names only (${aligned.error})`],
    });
  }
  const { specs, changes: found } = aligned.value;
  const kinds = new Map<OasdiffChange, AddedType>();
  const writtenByPlace = groupByPlace(written.value);
  const changes: OasdiffChange[] = [];
  const shown = found
    .filter((change) => change.operation !== undefined)
    .flatMap((change) => {
      const read = specs.readChange(change);
      if (read === undefined) return [];
      const kind = TYPE_ADDED.test(change.id) ? specs.classifyAdded(change.text) : undefined;
      // The lines of a temporary copy say nothing about the spec.
      const { baseSource: _base, revisionSource: _revision, ...rest } = read;
      const named = rest as OasdiffChange;
      if (kind !== undefined) kinds.set(named, kind);
      return [named];
    });
  for (const [place, group] of groupByPlace(shown)) {
    const same = writtenByPlace.get(place) ?? [];
    const [first] = same;
    // One change of a base type is found again in every type that inherits from it.
    const isOfBaseType = same.length === 1 && first !== undefined && !UNION_SEGMENT.test(first.text);
    const listed = isOfBaseType ? group.slice(0, 1) : dedupeByText(group);
    for (const change of listed) {
      const source = same.find(({ text }) => text === change.text) ?? first;
      if (isOfBaseType && group.length > 1 && first !== undefined) change.text = first.text;
      if (source?.baseSource !== undefined) change.baseSource = source.baseSource;
      if (source?.revisionSource !== undefined) change.revisionSource = source.revisionSource;
      changes.push(change);
    }
  }
  const places = new Set(changes.map(getPlace));
  const kept = written.value.filter((change) => {
    if (change.operation === undefined) return true;
    if (!isBreaking(change) || places.has(getPlace(change))) return false;
    return !specs.isRead(change.operation, change.path ?? "", getDirection(change));
  });
  const { unmatched } = specs;
  return ok({
    changes: [...changes, ...kept],
    isBreak(change) {
      const kind = kinds.get(change);
      if (kind !== undefined) return kind === "new-key";
      return isLoweredBreaking(change) ? true : undefined;
    },
    notes:
      unmatched.length > 0
        ? [`types derived from ${unmatched.join(", ")} were not compared: only one spec names them`]
        : [],
  });
}

/** The side of an operation that a change belongs to. */
const getDirection = (change: OasdiffChange) => (/(?:^|-)response-/.test(change.id) ? "response" : "request");

/** What a change is about, whatever types its path goes through. */
const getPlace = (change: OasdiffChange) =>
  [change.id, change.operation, change.path, change.text.replace(COMPOSITION_SEGMENT, "")].join("\n");

function groupByPlace(changes: OasdiffChange[]): Map<string, OasdiffChange[]> {
  const groups = new Map<string, OasdiffChange[]>();
  for (const change of changes) {
    const place = getPlace(change);
    const group = groups.get(place);
    if (group === undefined) groups.set(place, [change]);
    else group.push(change);
  }
  return groups;
}

const dedupeByText = (changes: OasdiffChange[]) => [
  ...new Map(changes.map((change) => [change.text, change])).values(),
];

type AlignedComparison = { specs: AlignedSpecs; changes: OasdiffChange[] };

async function compareAligned(changelog: Changelog): Promise<Result<AlignedComparison>> {
  const [base, revision] = await Promise.all([
    readDocument(changelog, changelog.baseFile),
    readDocument(changelog, changelog.revisionFile),
  ]);
  if (!base.ok) return base;
  if (!revision.ok) return revision;
  const specs = alignSpecs(base.value, revision.value);
  // Both documents are written in one notation, whatever version the specs declare.
  const changes = await runOnCopies({ ...changelog, isCrossVersion: false }, specs.documents);
  return changes.ok ? ok({ specs, changes: changes.value }) : changes;
}

async function readDocument({ oasdiff, env }: Changelog, file: string): Promise<Result<SchemaDocument>> {
  const text = await readFile(file, "utf8");
  const document = parseSchemaDocument(text);
  if (document !== undefined) return ok(document);
  const converted = await convertYaml({ oasdiff, env }, file, text);
  if (!converted.ok) return converted;
  const parsed = parseSchemaDocument(converted.value);
  if (parsed === undefined) return err("oasdiff upgrade printed no JSON document");
  // The conversion declares the newest version; what the spec means still depends on its own.
  return ok({ ...parsed, openapi: findSpecDeclaration(text)?.version ?? parsed.openapi });
}

/** `nullable` as a key; in any other place the same text is restored after the conversion too. */
const NULLABLE_KEY = /nullable(?=["']?[ \t]*:)/g;

/**
 * A YAML spec as JSON. oasdiff rewrites `nullable` to the notation of 3.1 and drops it beside an `allOf` or a `oneOf`,
 * so it gets the spec with the key under a name that it keeps, as it keeps every `x-` key.
 */
async function convertYaml(
  { oasdiff, env }: Pick<Changelog, "oasdiff" | "env">,
  file: string,
  text: string,
): Promise<Result<string>> {
  const marker = `x-nullable-${randomUUID()}`;
  const copy = toCopy(file, "yaml");
  try {
    await writeFile(copy, text.replace(NULLABLE_KEY, marker), { flag: "wx" });
    const converted = await convertToJson({ oasdiff, file: copy, env });
    return converted.ok ? ok(converted.value.replaceAll(marker, "nullable")) : converted;
  } finally {
    await rm(copy, { force: true });
  }
}

/**
 * The name of a temporary copy next to a spec, so that its relative references still work. The folder holds the files
 * of a ref, so a copy gets a name no ref can know and is only ever created, never written over what is there.
 */
const toCopy = (file: string, side: string) =>
  join(dirname(file), `.softure-compat-${side}-${randomUUID()}-${basename(file)}`);

/** Runs oasdiff on temporary copies next to the specs. */
async function runOnCopies(
  changelog: Changelog,
  documents: Both<SchemaDocument>,
): Promise<Result<OasdiffChange[]>> {
  const baseFile = toCopy(changelog.baseFile, "base");
  const revisionFile = toCopy(changelog.revisionFile, "revision");
  try {
    await writeFile(baseFile, JSON.stringify(documents[0]), { flag: "wx" });
    await writeFile(revisionFile, JSON.stringify(documents[1]), { flag: "wx" });
    return await runOasdiffChangelog({ ...changelog, baseFile, revisionFile });
  } finally {
    await Promise.all([baseFile, revisionFile].map((file) => rm(file, { force: true })));
  }
}
