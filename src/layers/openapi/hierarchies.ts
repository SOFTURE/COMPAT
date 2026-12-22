import { getAlternatives, getMapping, getRefName, isRecord, type SchemaDocument } from "./schema-document.js";

/**
 * What a value of a base type can be: a component, the discriminator key that announces it when there is one, and
 * whether the base type lists it in a `oneOf` of its own.
 */
export type Member = { key?: string; name: string; isListed: boolean };

/** Base types by name, with their members. */
export type Hierarchies = ReadonlyMap<string, Member[]>;

/** The base types of a document: components whose value is announced to be another component that inherits from them. */
export function findHierarchies(document: SchemaDocument): Hierarchies {
  const { schemas } = document.components;
  const ancestors = getAncestors(schemas);
  const inherits = (name: string, from: string) => ancestors.get(name)?.has(from) === true;
  const announced = new Map<string, Member[]>();
  for (const [name, schema] of Object.entries(schemas)) {
    const listed = getAlternatives(schema);
    // A written `oneOf` of types that do not inherit from the schema is a union, not a base type.
    if (listed !== undefined && !listed.some((item) => inherits(item, name))) continue;
    const isListed = listed !== undefined;
    const mapped = [...getMapping(schema, schemas)];
    const members =
      mapped.length > 0
        ? mapped.map(([key, item]) => ({ key, name: item, isListed }))
        : (listed ?? []).map((item) => ({ name: item, isListed }));
    if (members.length > 0) announced.set(name, members);
  }
  const hierarchies = new Map<string, Member[]>();
  if (announced.size === 0) return hierarchies;
  for (const name of Object.keys(schemas)) {
    const root = announced.has(name)
      ? name
      : [...(ancestors.get(name) ?? [])].find((item) => announced.has(item));
    if (root === undefined) continue;
    const members = (announced.get(root) ?? []).filter(
      (member) => root === name || member.name === name || inherits(member.name, name),
    );
    if (members.every((member) => member.name === name)) continue;
    const isAnnounced = members.some((member) => member.name === name);
    const isValue = !isAnnounced && canBeItself(document, root, [name, ...(ancestors.get(name) ?? [])]);
    hierarchies.set(name, isValue ? [{ name, isListed: true }, ...members] : members);
  }
  return hierarchies;
}

/** Every component a component inherits from through `allOf`, the nearest first. */
function getAncestors(schemas: SchemaDocument["components"]["schemas"]): Map<string, Set<string>> {
  const getParents = (name: string): string[] => {
    const schema = schemas[name];
    const branches = isRecord(schema) && Array.isArray(schema.allOf) ? schema.allOf : [];
    return branches
      .flatMap((branch) => getRefName(branch) ?? [])
      .filter((item) => Object.hasOwn(schemas, item));
  };
  return new Map(
    Object.keys(schemas).map((name) => {
      const found = new Set(getParents(name));
      for (const parent of found) for (const next of getParents(parent)) found.add(next);
      return [name, found];
    }),
  );
}

/**
 * Whether a value can be a base type itself although no key announces it: when the discriminator is not required, or
 * when NSwag wrote the spec, which marks a base class that is abstract and lists no key for one that is not. The
 * `lineage` is the base type and what it inherits from; `root` is the one of them that has the discriminator.
 */
function canBeItself(document: SchemaDocument, root: string, lineage: string[]): boolean {
  const schemas = lineage.map((name) => document.components.schemas[name]).filter(isRecord);
  const [schema] = schemas;
  if (schema?.["x-abstract"] === true || getAlternatives(schema) !== undefined) return false;
  const generator = document["x-generator"];
  if (typeof generator === "string" && generator.startsWith("NSwag")) return true;
  const rootSchema = document.components.schemas[root];
  const discriminator = isRecord(rootSchema) ? rootSchema.discriminator : undefined;
  const property = isRecord(discriminator) ? discriminator.propertyName : undefined;
  const parts = schemas.flatMap((item) => [item, ...(Array.isArray(item.allOf) ? item.allOf : [])]);
  return !parts
    .filter(isRecord)
    .some(({ required }) => Array.isArray(required) && required.includes(property));
}
