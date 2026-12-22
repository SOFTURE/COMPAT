import { z } from "zod";

export type Schema = Record<string, unknown>;

const documentSchema = z.looseObject({
  components: z.looseObject({ schemas: z.record(z.string(), z.unknown()) }),
});

/** A spec with the schemas it names under `components`. */
export type SchemaDocument = z.infer<typeof documentSchema>;

export const SCHEMA_REF = "#/components/schemas/";

/** Reads a JSON spec; `undefined` when it is not JSON (a YAML spec). */
export function parseSchemaDocument(text: string): SchemaDocument | undefined {
  try {
    const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (!isRecord(raw)) return undefined;
    const components = isRecord(raw.components) ? raw.components : {};
    const schemas = isRecord(components.schemas) ? components.schemas : {};
    return documentSchema.parse({ ...raw, components: { ...components, schemas } });
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What a local reference (`#/components/...`) points to, or `undefined` for one that leads nowhere or out of the document. */
export function findTarget(document: SchemaDocument, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let value: unknown = document;
  for (const part of ref.slice(2).split("/")) {
    const key = decodePointer(part);
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Schema)[key];
  }
  return value;
}

function decodePointer(part: string): string {
  let text = part;
  try {
    text = decodeURIComponent(part);
  } catch {
    // A name with a lone `%` is written as it is.
  }
  return text.replaceAll("~1", "/").replaceAll("~0", "~");
}

/** The component a schema refers to with a `$ref`, or `undefined` when it is no such reference. */
export function getRefName(schema: unknown): string | undefined {
  const ref = isRecord(schema) ? schema.$ref : undefined;
  if (typeof ref !== "string" || !ref.startsWith(SCHEMA_REF)) return undefined;
  const name = ref.slice(SCHEMA_REF.length);
  return name.includes("/") ? undefined : decodePointer(name);
}

/** The components of `discriminator.mapping` by their key; a value is a reference or a plain schema name. */
export function getMapping(schema: unknown, schemas: Schema): Map<string, string> {
  const discriminator = isRecord(schema) ? schema.discriminator : undefined;
  const mapping = isRecord(discriminator) ? discriminator.mapping : undefined;
  const entries = isRecord(mapping) ? Object.entries(mapping) : [];
  return new Map(
    entries.flatMap(([key, value]): [string, string][] => {
      if (typeof value !== "string") return [];
      const name = getRefName({ $ref: value }) ?? value;
      return Object.hasOwn(schemas, name) ? [[key, name]] : [];
    }),
  );
}

/** The component names in the `oneOf` or `anyOf` of a schema, or `undefined` when it has neither. */
export function getAlternatives(schema: unknown): string[] | undefined {
  if (!isRecord(schema)) return undefined;
  const branches = schema.oneOf ?? schema.anyOf;
  if (!Array.isArray(branches)) return undefined;
  return branches.flatMap((branch) => getRefName(branch) ?? []);
}
