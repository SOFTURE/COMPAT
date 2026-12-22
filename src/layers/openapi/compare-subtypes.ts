import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { ok, type Result } from "../../result.js";
import { type OasdiffChange, runOasdiffChangelog } from "./oasdiff.js";
import { settleAllOfChanges } from "./settle-all-of.js";

type Changelog = Omit<Parameters<typeof runOasdiffChangelog>[0], "isFlattened">;
type Schemas = Record<string, unknown>;

const SCHEMA_REF = "#/components/schemas/";
/** Names the union that stands for a base type in the temporary copies. */
const UNION_SUFFIX = "__subtypes";
/** A subtype that is new in a response, or that a request no longer takes. */
const SUBTYPE_SET_CHANGE = /^(?:request-.*one-of-removed|response-.*one-of-added)$/;
const YAML_MAPPING = /^[ \t]*["']?discriminator["']?[ \t]*:.*(?:\r?\n[ \t]+.*){0,3}?\r?\n?.*\bmapping\b/m;

const documentSchema = z.looseObject({
  components: z.looseObject({ schemas: z.record(z.string(), z.unknown()) }),
});
const baseTypeSchema = z.looseObject({
  discriminator: z.looseObject({ mapping: z.record(z.string(), z.string()) }),
  oneOf: z.undefined().optional(),
  anyOf: z.undefined().optional(),
});

/** What the comparison of subtypes adds to the changes oasdiff found in the specs as they are. */
export type SubtypeChanges = {
  changes: OasdiffChange[];
  isBreak: (change: OasdiffChange) => boolean | undefined;
  /** Set when the spec has such types and they could not be compared. */
  note?: string;
};

const NOTHING: SubtypeChanges = { changes: [], isBreak: () => undefined };

/**
 * Compares the types a base type names only in `discriminator.mapping`, the way .NET generators write inheritance.
 * oasdiff follows `oneOf` but not a mapping, so a change of a derived type would go unseen. In temporary copies of
 * both specs every use of such a base type becomes a `oneOf` of its subtypes; only what that adds is returned.
 */
export async function compareSubtypes(changelog: Changelog): Promise<Result<SubtypeChanges>> {
  const texts = [await readFile(changelog.baseFile, "utf8"), await readFile(changelog.revisionFile, "utf8")];
  const [base, revision] = texts.map(parseDocument);
  if (base === undefined || revision === undefined) {
    return ok(
      texts.every((text) => YAML_MAPPING.test(text))
        ? { ...NOTHING, note: "types named only in a discriminator mapping were not compared (YAML spec)" }
        : NOTHING,
    );
  }
  const names = getBaseTypes(base).filter((name) => getBaseTypes(revision).includes(name));
  if (names.length === 0) return ok(NOTHING);

  const files: string[] = [];
  try {
    const writeCopy = async (file: string, document: Document): Promise<string> => {
      const copy = join(dirname(file), `.softure-compat-subtypes-${files.length}-${basename(file)}`);
      files.push(copy);
      await writeFile(copy, JSON.stringify(useUnions(document, names)), "utf8");
      return copy;
    };
    const copies = {
      ...changelog,
      baseFile: await writeCopy(changelog.baseFile, base),
      revisionFile: await writeCopy(changelog.revisionFile, revision),
    };
    const compared = await runOasdiffChangelog(copies);
    if (!compared.ok) return compared;
    const isBreak = await settleAllOfChanges(compared.value, copies);
    const changes = compared.value.filter((change) => isSubtypeChange(change, names)).map(dropSources);
    return ok({ changes, isBreak: (change) => (isSubtypeAdded(change) ? false : isBreak(change)) });
  } finally {
    await Promise.all(files.map((file) => rm(file, { force: true })));
  }
}

type Document = z.infer<typeof documentSchema>;

function parseDocument(text: string): Document | undefined {
  try {
    const parsed = documentSchema.safeParse(JSON.parse(text.replace(/^\uFEFF/, "")));
    // A JSON spec without schemas has no subtypes either.
    return parsed.success ? parsed.data : { components: { schemas: {} } };
  } catch {
    return undefined;
  }
}

/** Schemas that name subtypes in a mapping and do not list them in a `oneOf` or `anyOf`. */
function getBaseTypes(document: Document): string[] {
  const { schemas } = document.components;
  return Object.keys(schemas).filter((name) => getSubtypes(schemas, name).length > 0);
}

function getSubtypes(schemas: Schemas, name: string): string[] {
  const parsed = baseTypeSchema.safeParse(schemas[name]);
  if (!parsed.success) return [];
  const targets = Object.values(parsed.data.discriminator.mapping).map((target) =>
    target.startsWith(SCHEMA_REF) ? target.slice(SCHEMA_REF.length) : target,
  );
  return [...new Set(targets)].filter((target) => target !== name && target in schemas);
}

/** The document with every use of the base types, except inheriting from them, turned into the union of their subtypes. */
function useUnions(document: Document, names: string[]): unknown {
  const { schemas } = document.components;
  const toUnion = new Map(
    names.map((name) => [`${SCHEMA_REF}${name}`, `${SCHEMA_REF}${name}${UNION_SUFFIX}`]),
  );
  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === "$ref" && typeof item === "string" ? (toUnion.get(item) ?? item) : rewrite(item),
      ]),
    );
  };
  const rewriteSchema = (schema: unknown): unknown => {
    const rewritten = rewrite(schema);
    const { allOf } = schema as { allOf?: unknown };
    if (!Array.isArray(allOf)) return rewritten;
    // The branches of a type's own `allOf` are what it inherits from; what they hold may still use a base type.
    const branches = allOf.map((branch) => (typeof branch?.$ref === "string" ? branch : rewrite(branch)));
    return { ...(rewritten as object), allOf: branches };
  };
  const unions = names.map((name) => [
    `${name}${UNION_SUFFIX}`,
    { oneOf: getSubtypes(schemas, name).map((subtype) => ({ $ref: `${SCHEMA_REF}${subtype}` })) },
  ]);
  const { components, ...rest } = document;
  return {
    ...(rewrite(rest) as object),
    components: {
      ...(rewrite({ ...components, schemas: {} }) as object),
      schemas: {
        ...Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, rewriteSchema(schema)])),
        ...Object.fromEntries(unions),
      },
    },
  };
}

/** Whether the change is in a subtype itself: what a base type changes is found without the unions too. */
function isSubtypeChange(change: OasdiffChange, names: string[]): boolean {
  if (SUBTYPE_SET_CHANGE.test(change.id)) return true;
  return (
    change.text.includes(`oneOf[${SCHEMA_REF}`) &&
    !names.some((name) => change.text.includes(`allOf[${SCHEMA_REF}${name}]`))
  );
}

/** A new subtype is an ordinary extension: an old client meets it only once somebody uses it. */
function isSubtypeAdded(change: OasdiffChange): boolean {
  return /^response-.*one-of-added$/.test(change.id);
}

/** The lines of a temporary copy say nothing about the spec. */
function dropSources({
  baseSource: _base,
  revisionSource: _revision,
  ...change
}: OasdiffChange): OasdiffChange {
  return change as OasdiffChange;
}
