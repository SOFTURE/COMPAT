import { getMapping, isRecord, SCHEMA_REF, type SchemaDocument, type Schemas } from "./schema-document.js";

/** Base name to revision name. */
export type Renames = ReadonlyMap<string, string>;

/** Calls `visit` for every object of a JSON value. */
function walk(value: unknown, visit: (value: Record<string, unknown>) => void): void {
  if (Array.isArray(value)) for (const item of value) walk(item, visit);
  if (!isRecord(value)) return;
  visit(value);
  for (const item of Object.values(value)) walk(item, visit);
}

/** Every component that some discriminator of the document names with a key, by that key. */
function getKeyedNames(document: SchemaDocument): Map<string, Set<string>> {
  const namesByKey = new Map<string, Set<string>>();
  walk(document, (value) => {
    for (const [key, name] of getMapping(value, document.components.schemas)) {
      namesByKey.set(key, (namesByKey.get(key) ?? new Set()).add(name));
    }
  });
  return namesByKey;
}

/** The names of `from` paired with the names of `to` that share a label, when the label tells exactly one of each. */
function pairByLabel(from: Map<string, string[]>, to: Map<string, string[]>): [string, string][] {
  return [...from].flatMap(([label, names]): [string, string][] => {
    const others = to.get(label) ?? [];
    return names.length === 1 && others.length === 1 ? [[names[0] as string, others[0] as string]] : [];
  });
}

function groupBy(names: string[], getLabels: (name: string) => string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const name of names) {
    for (const label of new Set(getLabels(name))) {
      const group = groups.get(label);
      if (group === undefined) groups.set(label, [name]);
      else group.push(name);
    }
  }
  return groups;
}

/**
 * The components that only changed their name, which no client can see. A pair is a component gone from the base and
 * one new in the revision that a discriminator names with the same key, that are base types of the same keys, or
 * that have the same content once the pairs found so far are taken into account.
 */
export function findRenames(base: SchemaDocument, revision: SchemaDocument): Renames {
  const from = base.components.schemas;
  const to = revision.components.schemas;
  const gone = Object.keys(from).filter((name) => !Object.hasOwn(to, name));
  const added = Object.keys(to).filter((name) => !Object.hasOwn(from, name));
  const renames = new Map<string, string>();
  if (gone.length === 0 || added.length === 0) return renames;
  const taken = new Set<string>();
  const addPairs = (pairs: [string, string][]) => {
    for (const [name, other] of pairs) {
      if (renames.has(name) || taken.has(other)) continue;
      renames.set(name, other);
      taken.add(other);
    }
  };
  const getKeys = (keyed: Map<string, Set<string>>) => (name: string) =>
    [...keyed].flatMap(([key, names]) => (names.has(name) ? [key] : []));
  const getOwnKeys = (schemas: Schemas) => (name: string) => [...getMapping(schemas[name], schemas).keys()];
  addPairs(
    pairByLabel(
      groupBy(gone, getKeys(getKeyedNames(base))),
      groupBy(added, getKeys(getKeyedNames(revision))),
    ),
  );
  addPairs(pairByLabel(groupBy(gone, getOwnKeys(from)), groupBy(added, getOwnKeys(to))));
  // A pair can make the types that use it equal too, so this repeats until nothing new is found.
  for (let known = -1; known < renames.size; ) {
    known = renames.size;
    const left = gone.filter((name) => !renames.has(name));
    const open = added.filter((name) => !taken.has(name));
    addPairs(
      pairByLabel(
        groupBy(left, (name) => [describeContent(from[name], name, renames)]),
        groupBy(open, (name) => [describeContent(to[name], name, new Map())]),
      ),
    );
  }
  return renames;
}

const OWN_NAME = "(itself)";

/** The content of a schema as text, without the words that only document it. */
function describeContent(schema: unknown, name: string, renames: Renames): string {
  return JSON.stringify(renameRefs(schema, new Map([...renames, [name, OWN_NAME]])), (key, value: unknown) =>
    (key === "description" || key === "title") && typeof value === "string" ? undefined : value,
  );
}

/** Renames the components in every reference; a discriminator's mapping may also hold their plain names. */
function renameRefs(value: unknown, renames: Renames, isMapping = false): unknown {
  if (Array.isArray(value)) return value.map((item) => renameRefs(item, renames));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (typeof item !== "string") {
        return [key, renameRefs(item, renames, key === "mapping" && "propertyName" in value)];
      }
      const isRef = item.startsWith(SCHEMA_REF);
      const name = isRef || isMapping ? renames.get(isRef ? item.slice(SCHEMA_REF.length) : item) : undefined;
      return [key, name === undefined ? item : `${SCHEMA_REF}${name}`];
    }),
  );
}

/** The base document with the names of the revision. */
export function applyRenames(document: SchemaDocument, renames: Renames): SchemaDocument {
  if (renames.size === 0) return document;
  const renamed = renameRefs(document, renames) as SchemaDocument;
  const schemas = Object.entries(renamed.components.schemas);
  return {
    ...renamed,
    components: {
      ...renamed.components,
      schemas: Object.fromEntries(schemas.map(([name, schema]) => [renames.get(name) ?? name, schema])),
    },
  };
}
