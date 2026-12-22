import { z } from "zod";

export type Schemas = Record<string, unknown>;

const documentSchema = z.looseObject({
  components: z.looseObject({ schemas: z.record(z.string(), z.unknown()) }),
});

/** A JSON spec with the schemas it names under `components`. */
export type SchemaDocument = z.infer<typeof documentSchema>;

export const SCHEMA_REF = "#/components/schemas/";

/** Reads a JSON spec; `undefined` when it is not JSON (a YAML spec). */
export function parseSchemaDocument(text: string): SchemaDocument | undefined {
  try {
    const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    const parsed = documentSchema.safeParse(raw);
    return parsed.success ? parsed.data : { ...(raw as object), components: { schemas: {} } };
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The component a schema refers to with a `$ref`, or `undefined` when it is no such reference. */
export function getRefName(schema: unknown): string | undefined {
  const ref = isRecord(schema) ? schema.$ref : undefined;
  return typeof ref === "string" && ref.startsWith(SCHEMA_REF) ? ref.slice(SCHEMA_REF.length) : undefined;
}

export const toRef = (name: string) => ({ $ref: `${SCHEMA_REF}${name}` });

/** The components of `discriminator.mapping` by their key; a value is a reference or a plain schema name. */
export function getMapping(schema: unknown, schemas: Schemas): Map<string, string> {
  const discriminator = isRecord(schema) ? schema.discriminator : undefined;
  const mapping = isRecord(discriminator) ? discriminator.mapping : undefined;
  const entries = isRecord(mapping) ? Object.entries(mapping) : [];
  return new Map(
    entries.flatMap(([key, value]): [string, string][] => {
      if (typeof value !== "string") return [];
      const name = value.startsWith(SCHEMA_REF) ? value.slice(SCHEMA_REF.length) : value;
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
