import { isDeepStrictEqual } from "node:util";
import { isRecord, type Schema } from "./schema-document.js";

/** What several schemas say together about one value that has to match all of them. */
export type MergedSchema = {
  /** Everything that is not listed below, as the schemas write it. */
  keywords: Schema;
  isNullable: boolean;
  properties: Map<string, unknown[]>;
  required: Set<string>;
  items: unknown[];
  /** The schemas of the values of a map. */
  values: unknown[];
};

/** Words that only document a schema: the first schema that has one wins. */
const DOCUMENTATION =
  /^(?:title|description|examples?|default|externalDocs|xml|deprecated|\$comment|\$id|\$schema|\$anchor|x-.*)$/;
const LOWEST = new Set(["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"]);
const HIGHEST = new Set(["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"]);
const DIRECTIONS = ["readOnly", "writeOnly"];
const FLAGS = new Set([...DIRECTIONS, "uniqueItems"]);

export const isDocumentation = (keyword: string) => DOCUMENTATION.test(keyword);

const toList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

/** Whether a keyword says something about the place that uses a value (`default`, `readOnly`), not about the value. */
const isAnnotation = (keyword: string) => DIRECTIONS.includes(keyword) || isDocumentation(keyword);

/** The keywords of a schema that stay with the place when its value is one of several types. */
export const pickAnnotations = (keywords: Schema): Schema =>
  Object.fromEntries(Object.entries(keywords).filter(([keyword]) => isAnnotation(keyword)));

/** Whether a schema says anything about the value, beyond annotations and that it may be `null`. */
export function isConstraining(schema: Schema): boolean {
  return Object.keys(schema).some((keyword) => keyword !== "nullable" && !isAnnotation(keyword));
}

/** Whether a schema says which values are allowed at all; `maxLength` alone says nothing about `null`. */
const isTyped = (schema: Schema) => schema.type !== undefined || listValues(schema) !== undefined;

/** The values a schema lists; `const` (OpenAPI 3.1) lists one. */
const listValues = ({ enum: values, const: value }: Schema): unknown[] | undefined =>
  Array.isArray(values) ? values : value === undefined ? undefined : [value];

/** Whether `null` is the only value a schema allows. */
export function isNullOnly(schema: Schema): boolean {
  const values = listValues(schema);
  return schema.type === "null" || (values?.length === 1 && values[0] === null);
}

export function allowsNull(schema: Schema): boolean {
  if (schema.nullable === true || toList(schema.type).includes("null")) return true;
  return schema.type === undefined && listValues(schema)?.includes(null) === true;
}

/** Merges schemas without `$ref`, `allOf`, `oneOf` and `anyOf`; `undefined` when two of them cannot be combined. */
export function mergeSchemas(schemas: Schema[]): MergedSchema | undefined {
  const merged: MergedSchema = {
    keywords: {},
    isNullable: false,
    properties: new Map(),
    required: new Set(),
    items: [],
    values: [],
  };
  const [outer] = schemas;
  const typed = schemas.filter(isTyped);
  // A generator writes a nullable reference as `nullable: true` beside the `allOf`; between the others all must allow it.
  merged.isNullable =
    (outer !== undefined && allowsNull(outer)) || (typed.length > 0 && typed.every(allowsNull));
  for (const schema of schemas) {
    for (const [keyword, value] of Object.entries(normalizeBounds(schema))) {
      if (!addKeyword(merged, keyword, value)) return undefined;
    }
  }
  const { keywords } = merged;
  if (schemas.some(isNullOnly)) {
    if (keywords.type !== undefined && !merged.isNullable) return undefined;
    keywords.type = "null";
  } else if (keywords.type === undefined) {
    const type = inferType(merged);
    if (type !== undefined) keywords.type = type;
  }
  return { ...merged, keywords: normalizeContent(keywords) };
}

/** `true` as a schema: a value of any type, `null` too, which `{}` leaves open in OpenAPI 3.0. */
export const ANY_VALUE: Schema = { "x-any-value": true };

/** Whether a merged schema allows any value, apart from what it says about `null`. */
export const isAnyValue = ({ keywords, properties, required, items, values }: MergedSchema): boolean =>
  !isConstraining(keywords) && properties.size + required.size + items.length + values.length === 0;

/** Bytes in a string: `contentMediaType` and `contentEncoding` (3.1) as the `format` that says the same (3.0). */
function normalizeContent(keywords: Schema): Schema {
  if (keywords.type !== "string") return keywords;
  const { contentMediaType, contentEncoding, format, ...rest } = keywords;
  const isFormat = (name: string) => format === undefined || format === name;
  if (contentEncoding === "base64" && isFormat("byte"))
    return { ...rest, format: "byte", ...(contentMediaType === undefined ? {} : { contentMediaType }) };
  if (contentMediaType === "application/octet-stream" && contentEncoding === undefined && isFormat("binary"))
    return { ...rest, format: "binary" };
  return keywords;
}

/** `exclusiveMinimum: true` beside `minimum: 1` (OpenAPI 3.0) as `exclusiveMinimum: 1` (3.1). */
function normalizeBounds(schema: Schema): Schema {
  let result = schema;
  for (const [flag, bound] of [
    ["exclusiveMinimum", "minimum"],
    ["exclusiveMaximum", "maximum"],
  ] as const) {
    if (typeof schema[flag] !== "boolean") continue;
    const { [flag]: isExclusive, [bound]: limit, ...rest } = result;
    result = limit === undefined ? rest : { ...rest, [isExclusive === true ? flag : bound]: limit };
  }
  return result;
}

/**
 * The bounds of a merged schema as OpenAPI 3.0 writes them, `exclusiveMinimum: true` beside `minimum: 1`, the reverse of
 * `normalizeBounds`: oasdiff then tells a bound that moved from one that only includes its limit now.
 */
export function toVersion30Bounds(keywords: Schema): Schema {
  const result = { ...keywords };
  for (const [flag, bound, isCloser] of [
    ["exclusiveMinimum", "minimum", (limit: number, other: number) => limit >= other],
    ["exclusiveMaximum", "maximum", (limit: number, other: number) => limit <= other],
  ] as const) {
    const { [flag]: limit, [bound]: other } = keywords;
    if (typeof limit !== "number") continue;
    delete result[flag];
    if (typeof other !== "number" || isCloser(limit, other))
      Object.assign(result, { [bound]: limit, [flag]: true });
  }
  return result;
}

function addKeyword(merged: MergedSchema, keyword: string, value: unknown): boolean {
  const { keywords, properties, required, items, values } = merged;
  switch (keyword) {
    case "nullable":
      return true;
    case "properties":
      if (!isRecord(value)) return false;
      for (const [name, schema] of Object.entries(value)) {
        properties.set(name, [...(properties.get(name) ?? []), schema]);
      }
      return true;
    case "required":
      for (const name of toList(value)) required.add(String(name));
      return true;
    case "items":
      items.push(value);
      return true;
    case "additionalProperties":
      // oasdiff does not compare whether an object is closed, and closed parts of one type exclude each other.
      if (value !== false) values.push(value);
      return true;
    case "type":
      return addType(keywords, value);
    case "enum":
      return addEnum(keywords, value);
    case "const":
      return addEnum(keywords, [value]);
  }
  const known = keywords[keyword];
  if (known === undefined || isDocumentation(keyword)) keywords[keyword] = known ?? value;
  else if (FLAGS.has(keyword)) keywords[keyword] = known === true || value === true;
  else if (LOWEST.has(keyword)) keywords[keyword] = Math.min(Number(known), Number(value));
  else if (HIGHEST.has(keyword)) keywords[keyword] = Math.max(Number(known), Number(value));
  else return isDeepStrictEqual(known, value);
  return true;
}

function addType(keywords: Schema, value: unknown): boolean {
  const types = toList(value).filter((type) => type !== "null");
  if (types.length === 0) return true;
  const known = keywords.type === undefined ? types : toList(keywords.type);
  const isAllowed = (type: unknown, by: unknown[]) =>
    by.includes(type) || (type === "integer" && by.includes("number"));
  const shared = [
    ...new Set([
      ...types.filter((type) => isAllowed(type, known)),
      ...known.filter((type) => isAllowed(type, types)),
    ]),
  ];
  if (shared.length === 0) return false;
  keywords.type = shared.length === 1 ? shared[0] : shared;
  return true;
}

function addEnum(keywords: Schema, value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  // `null` in the list says again that the value is nullable.
  const values = value.filter((item) => item !== null);
  const known = keywords.enum;
  const shared = Array.isArray(known) ? known.filter((item) => values.includes(item)) : values;
  if (shared.length === 0) return value.includes(null) && known === undefined;
  keywords.enum = shared;
  return true;
}

function inferType({ keywords, properties, required, items, values }: MergedSchema): string | undefined {
  if (properties.size > 0 || required.size > 0 || values.some((value) => value !== true)) return "object";
  if (items.length > 0) return "array";
  const listed: unknown[] = Array.isArray(keywords.enum) ? keywords.enum : [];
  if (listed.length === 0) return undefined;
  if (listed.every(Number.isInteger)) return "integer";
  return ["string", "number", "boolean"].find((type) => listed.every((item) => typeof item === type));
}
