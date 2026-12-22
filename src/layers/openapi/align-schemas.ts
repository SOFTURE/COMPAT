import {
  getAlternatives,
  getMapping,
  getRefName,
  isRecord,
  SCHEMA_REF,
  type SchemaDocument,
  type Schemas,
  toRef,
} from "./schema-document.js";
import { applyRenames, findRenames } from "./schema-renames.js";

/**
 * What a value of a base type can be: a component, the discriminator key that announces it when there is one, and
 * whether the base type lists it in a `oneOf` of its own.
 */
type Member = { key?: string; name: string; isListed?: boolean };

/** Base types by name, with their members. */
type Hierarchies = ReadonlyMap<string, Member[]>;

export type AddedMember = "new-type" | "new-key";

/** Both specs as documents in which oasdiff sees every type a value can have, and how to read its answer. */
export type AlignedSchemas = {
  base: SchemaDocument;
  revision: SchemaDocument;
  /** Puts the names of the specs back into a text about the documents. */
  restoreNames(text: string): string;
  /**
   * What a text about a member that is new in a `oneOf` says: `new-key` when a type the base already had is
   * announced by another key, `new-type` for an ordinary extension, `undefined` when oasdiff's own rating counts.
   */
  classifyAdded(text: string): AddedMember | undefined;
};

type Alignment = {
  /** `undefined` when the specs hold nothing oasdiff needs help with. */
  aligned: AlignedSchemas | undefined;
  /** Base types that have no counterpart in the other spec, so their derived types are not compared. */
  unmatched: string[];
};

/** Names in the aligned documents: every use of a base type, a member of one, a branch of a written `oneOf`. */
const USE_SUFFIX = "__subtypes";
const MEMBER_INFIX = "__subtype__";
const BRANCH_INFIX = "__key__";
const ALIGNED_NAME = /[\w.-]+?__(?:subtypes(?![\w.-])|subtype__[\w.-]*|key__[\w.-]*)/g;
/** The references that oasdiff names first in a change of a `oneOf`: added `a, b` to the ... */
const ADDED_MEMBERS = /^added `([^`]*)`/;

/** oasdiff matches the branches of a `oneOf` by their reference, so a name holds only what a reference can hold. */
const encodeName = (text: string) =>
  text.replace(/[^\w.-]/g, (char) => `_${char.codePointAt(0)?.toString(16)}_`);
const getBranchName = (key: string, name: string) => `${encodeName(name)}${BRANCH_INFIX}${encodeName(key)}`;
function getMemberName(parent: string, { key, name, isListed }: Member): string {
  if (key === undefined) return name;
  return isListed ? getBranchName(key, name) : `${encodeName(parent)}${MEMBER_INFIX}${encodeName(key)}`;
}

/**
 * Rewrites both specs so that oasdiff, which matches the branches of a `oneOf` by schema name and does not follow a
 * discriminator, compares what a client sees: a type that only changed its name gets one name, the uses of a base
 * type become a `oneOf` of the types it stands for, and a branch that a discriminator announces is known by its key.
 */
export function alignSchemas(baseDocument: SchemaDocument, revision: SchemaDocument): Alignment {
  const renames = findRenames(baseDocument, revision);
  const base = applyRenames(baseDocument, renames);
  const [baseTypes, revisionTypes] = [findHierarchies(base), findHierarchies(revision)];
  const shared = new Set([...baseTypes.keys()].filter((name) => revisionTypes.has(name)));
  const from = createRewriter(base, baseTypes, shared);
  const to = createRewriter(revision, revisionTypes, shared);
  const documents = { base: from.rewrite(), revision: to.rewrite() };
  const unmatched = listUnmatched([base, baseTypes], [revision, revisionTypes]);
  if (renames.size === 0 && from.names.size === 0 && to.names.size === 0) {
    return { aligned: undefined, unmatched };
  }
  const names = new Map([...from.names, ...to.names]);
  const added = classifyAddedMembers(from.names, to.names);
  const aligned: AlignedSchemas = {
    ...documents,
    restoreNames: (text) => text.replace(ALIGNED_NAME, (name) => names.get(name) ?? name),
    classifyAdded(text) {
      const members = ADDED_MEMBERS.exec(text)?.[1]?.split(", ") ?? [];
      const kinds = members.map((member) => added.get(member.replace(SCHEMA_REF, "")));
      if (kinds.includes("new-key")) return "new-key";
      return kinds.length > 0 && kinds.every((kind) => kind === "new-type") ? "new-type" : undefined;
    },
  };
  return { aligned, unmatched };
}

type Side = [document: SchemaDocument, hierarchies: Hierarchies];

/**
 * Base types of one spec that are no base type in the other, although the other has the schema, or has another base
 * type in its place. One that came or went without a replacement leaves nothing to compare.
 */
function listUnmatched(base: Side, revision: Side): string[] {
  const listOwn = ([, own]: Side, [, other]: Side) => [...own.keys()].filter((name) => !other.has(name));
  const [gone, added] = [listOwn(base, revision), listOwn(revision, base)];
  if (gone.length > 0 && added.length > 0) return [...gone, ...added];
  return [...gone, ...added].filter((name) =>
    [base, revision].every(([document]) => Object.hasOwn(document.components.schemas, name)),
  );
}

/** Members that only the revision has. A branch of a written `oneOf` that is a new type is left to oasdiff. */
function classifyAddedMembers(
  from: ReadonlyMap<string, string>,
  to: ReadonlyMap<string, string>,
): Map<string, AddedMember> {
  const getScope = (alias: string, name: string) =>
    alias.includes(MEMBER_INFIX) ? alias.slice(0, alias.indexOf(MEMBER_INFIX)) : `${name}${BRANCH_INFIX}`;
  const describe = (alias: string, name: string) => `${getScope(alias, name)} ${name}`;
  const known = new Set([...from].map(([alias, name]) => describe(alias, name)));
  const lost = new Set(
    [...from].filter(([alias]) => !to.has(alias)).map(([alias, name]) => describe(alias, name)),
  );
  return new Map(
    [...to].flatMap(([alias, name]): [string, AddedMember][] => {
      if (from.has(alias)) return [];
      const member = describe(alias, name);
      if (lost.has(member)) return [[alias, "new-key"]];
      return alias.includes(MEMBER_INFIX) || known.has(member) ? [[alias, "new-type"]] : [];
    }),
  );
}

/** The base types of a document: components whose value is announced to be another component that inherits from them. */
function findHierarchies(document: SchemaDocument): Hierarchies {
  const { schemas } = document.components;
  const ancestors = getAncestors(schemas);
  const inherits = (name: string, from: string) => ancestors.get(name)?.has(from) === true;
  const announced = new Map<string, Member[]>();
  for (const [name, schema] of Object.entries(schemas)) {
    const listed = getAlternatives(schema);
    // A written `oneOf` of types that do not inherit from the schema is a union, not a base type.
    if (listed !== undefined && !listed.some((item) => inherits(item, name))) continue;
    const mapped = [...getMapping(schema, schemas)];
    const keyed = mapped.length > 0 ? mapped : (listed ?? []).map((item) => [item, item] as const);
    const members = keyed.map(([key, item]) => ({ key, name: item, isListed: listed !== undefined }));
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
    hierarchies.set(name, isValue ? [{ name }, ...members] : members);
  }
  return hierarchies;
}

/** Every component a component inherits from through `allOf`, the nearest first. */
function getAncestors(schemas: Schemas): Map<string, Set<string>> {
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

type Rewriter = {
  rewrite(): SchemaDocument;
  /** The component behind every name the rewritten document adds; complete once `rewrite` returned. */
  names: Map<string, string>;
};

/** Rewrites one document; `shared` names the base types of both specs, the only ones whose uses can be compared. */
function createRewriter(document: SchemaDocument, hierarchies: Hierarchies, shared: Set<string>): Rewriter {
  const { schemas } = document.components;
  const names = new Map<string, string>();
  const copies: Record<string, unknown> = {};

  const addCopy = (alias: string, name: string): unknown => {
    if (alias !== name && !names.has(alias)) {
      names.set(alias, name);
      copies[alias] = rewriteComponent(name);
    }
    return toRef(alias);
  };
  const getMembers = (parent: string): Member[] =>
    shared.has(parent) ? (hierarchies.get(parent) ?? []) : [];

  /** The branches of a written `oneOf`: one per key, and for a base type also the members that are not listed. */
  const rewriteBranches = (branches: unknown[], mapping: Map<string, string>): unknown[] => {
    const listed = new Set(branches.flatMap((branch) => getRefName(branch) ?? []));
    return branches.flatMap((branch) => {
      const name = getRefName(branch);
      if (name === undefined || !Object.hasOwn(schemas, name)) return [rewrite(branch)];
      const keys = [...mapping].flatMap(([key, item]) => (item === name ? [key] : []));
      const members = getMembers(name);
      const own =
        keys.length > 0 ? keys.map((key) => addCopy(getBranchName(key, name), name)) : [toRef(name)];
      const isValue =
        keys.length > 0 || members.length === 0 || members.some((member) => member.name === name);
      const others = members.filter((member) => !listed.has(member.name));
      return [
        ...(isValue ? own : []),
        ...others.map((member) => addCopy(getMemberName(name, member), member.name)),
      ];
    });
  };

  const rewrite = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (!isRecord(value)) return value;
    const name = getRefName(value);
    if (name !== undefined && getMembers(name).length > 0) {
      const alias = `${encodeName(name)}${USE_SUFFIX}`;
      if (!names.has(alias)) {
        names.set(alias, name);
        copies[alias] = {
          oneOf: getMembers(name).map((member) => addCopy(getMemberName(name, member), member.name)),
        };
      }
      return { ...value, ...toRef(alias) };
    }
    const mapping = getMapping(value, schemas);
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]): [string, unknown][] => {
        if ((key === "oneOf" || key === "anyOf") && Array.isArray(item))
          return [[key, rewriteBranches(item, mapping)]];
        return key === "discriminator" && mapping.size > 0 ? [] : [[key, rewrite(item)]];
      }),
    );
  };

  /** A component; what it inherits from stays as it is, and a base type keeps only what is its own. */
  const rewriteComponent = (name: string): unknown => {
    const schema = schemas[name];
    if (!isRecord(schema)) return schema;
    const isBaseType = getMembers(name).length > 0;
    const { oneOf, anyOf, discriminator, ...own } = schema;
    const rewritten = rewrite(isBaseType ? own : schema) as Record<string, unknown>;
    if (!Array.isArray(schema.allOf)) return rewritten;
    const allOf = schema.allOf.map((branch) => (getRefName(branch) === undefined ? rewrite(branch) : branch));
    return { ...rewritten, allOf };
  };

  return {
    names,
    rewrite() {
      const { components, ...rest } = document;
      const { schemas: _schemas, ...others } = components;
      const rewritten = Object.fromEntries(
        Object.keys(schemas).map((name) => [name, rewriteComponent(name)]),
      );
      const rewrittenRest = rewrite(rest) as object;
      const rewrittenOthers = rewrite(others) as object;
      return {
        ...rewrittenRest,
        components: { ...rewrittenOthers, schemas: { ...rewritten, ...copies } },
      } as SchemaDocument;
    },
  };
}
