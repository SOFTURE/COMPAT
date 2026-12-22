import { findHierarchies, findInheritedMapping, getAncestors, type Member } from "./hierarchies.js";
import {
  ANY_VALUE,
  allowsNull,
  isConstraining,
  isNullOnly,
  type MergedSchema,
  mergeSchemas,
  pickAnnotations,
} from "./merge-schemas.js";
import {
  findTarget,
  getMapping,
  getRefName,
  isRecord,
  type Schema,
  type SchemaDocument,
} from "./schema-document.js";

/** One schema a value has to match. In a component an `allOf` means inheritance: it takes only what a base type has itself. */
type Part = { schema: Schema; isComponent: boolean };

/** The type of a value: the schemas it has to match all of, and the component that names it. */
export type TypeUse = {
  parts: Part[];
  name?: string;
  /** The value may be `null` too, whatever the parts say: a wrapper around one component says it. */
  isNullable?: boolean;
  /** Leaves out whether the value may be `null`, for a type of a union that says it already. */
  isWithoutNull?: boolean;
};

/** One of the types of a union; `key` is the value of the discriminator that announces it. */
export type Branch = {
  use: TypeUse;
  /** The type as the union lists it, without what stands beside the union. */
  listed: TypeUse;
  name?: string;
  key?: string;
  /** The discriminator of a union that gives this type no key: its name is the key, or what the property says itself. */
  propertyName?: string;
  /** Whether a `oneOf` or `anyOf` lists it; a discriminator mapping alone does not. */
  isListed: boolean;
};

export type Union = { keyword: "oneOf" | "anyOf"; branches: Branch[]; propertyName?: unknown };

/** A type with its references, base types and nullable wrappers resolved. */
export type TypeShape = {
  merged: MergedSchema;
  union?: Union;
  /** The component behind the value, also inside a wrapper. */
  name?: string;
  /** The base type that stands for the union, and what it has itself. */
  base?: { name: string; own: TypeUse };
};

export type SchemaReader = {
  isVersion30: boolean;
  toUse(schemas: unknown[]): TypeUse;
  /** Whether the document names the types that inherit from a component. */
  isBaseType(name: string): boolean;
  /** The shape of a type, or `undefined` for one that cannot be read. */
  read(use: TypeUse): TypeShape | undefined;
  /** Equal for two uses of the same schemas. */
  getKey(use: TypeUse): string;
};

const UNION = ["oneOf", "anyOf", "discriminator"];
const COMPOSITION = ["allOf", ...UNION];
/** What a schema may say beside one reference to be only a nullable reference. */
const WRAPPER_WORDS = new Set(["nullable", "title", "description"]);

const isNullType = (schema: unknown) => isRecord(schema) && isNullOnly(schema);

/** Reads the types of one document. */
export function createSchemaReader(document: SchemaDocument): SchemaReader {
  const { schemas } = document.components;
  const ancestors = getAncestors(schemas);
  const hierarchies = findHierarchies(document, ancestors);
  const isVersion30 = String(document.openapi).startsWith("3.0");
  const ids = new WeakMap<Schema, number>();
  const inlineIds = new Map<string, number>();
  const shapes = new Map<string, TypeShape | undefined>();
  const owns = new WeakMap<Schema, Schema>();
  const bases = new WeakMap<Schema, Schema>();
  let lastId = 0;

  /** Equal for one component and for inline schemas that are written alike, so that every use of a type is one use. */
  const getId = ({ schema, isComponent }: Part): number => {
    const known = ids.get(schema);
    if (known !== undefined) return known;
    const text = isComponent ? undefined : JSON.stringify(schema);
    const id = (text === undefined ? undefined : inlineIds.get(text)) ?? lastId + 1;
    lastId = Math.max(lastId, id);
    ids.set(schema, id);
    if (text !== undefined) inlineIds.set(text, id);
    return id;
  };
  const getKey = ({ parts, isNullable, isWithoutNull }: TypeUse) =>
    parts.map((part) => `${getId(part)}${part.isComponent ? "c" : ""}`).join("+") +
    (isNullable ? "?" : "") +
    (isWithoutNull ? "!" : "");
  /** A schema without some keywords; always the same object for the same schema, so that its key stays the same. */
  const omit = (schema: Schema, keywords: string[], cache: WeakMap<Schema, Schema>): Schema => {
    if (!keywords.some((keyword) => keyword in schema)) return schema;
    const known = cache.get(schema);
    if (known !== undefined) return known;
    const rest = Object.fromEntries(
      Object.entries(schema).filter(([keyword]) => !keywords.includes(keyword)),
    );
    cache.set(schema, rest);
    return rest;
  };

  /** What a component is itself: a base type without the types it stands for. */
  const getOwn = (name: string): TypeUse => {
    const target = schemas[name];
    const schema = isRecord(target) ? target : {};
    const own = hierarchies.has(name) ? omit(schema, UNION, bases) : schema;
    return { parts: [{ schema: own, isComponent: true }], name };
  };

  const toMemberBranch = (member: Member): Branch => {
    const use = getOwn(member.name);
    return { use, listed: use, ...member };
  };

  /**
   * The reference and whether `null` is allowed, for a schema that says nothing else. All uses of a component are then
   * one of two types, however many places wrap it: oasdiff follows every path through types it takes for different ones.
   */
  const unwrap = (value: unknown): { ref: Schema; isNullable: boolean } | undefined => {
    if (!isRecord(value)) return undefined;
    const [keyword, ...others] = Object.keys(value).filter((word) => !WRAPPER_WORDS.has(word));
    const items = keyword === undefined ? undefined : value[keyword];
    if (others.length > 0 || !["allOf", "oneOf", "anyOf"].includes(keyword ?? "") || !Array.isArray(items))
      return undefined;
    const types = keyword === "allOf" ? items : items.filter((item) => !isNullType(item));
    const [ref] = types;
    const name = getRefName(ref);
    if (types.length !== 1 || name === undefined || !Object.hasOwn(schemas, name) || hasSiblings(ref))
      return undefined;
    return { ref, isNullable: value.nullable === true || types.length < items.length };
  };

  const toUse = (values: unknown[]): TypeUse => {
    const wrapped = values.length === 1 ? unwrap(values[0]) : undefined;
    if (wrapped !== undefined) {
      const use = toUse([wrapped.ref]);
      return wrapped.isNullable ? { ...use, isNullable: true } : use;
    }
    const parts: Part[] = [];
    for (const value of values) {
      const schema = isRecord(value) ? value : value === true ? ANY_VALUE : { not: {} };
      const name = getRefName(schema);
      const isPlainRef = name !== undefined && Object.hasOwn(schemas, name) && !hasSiblings(schema);
      const [part] = isPlainRef && !hierarchies.has(name) ? getOwn(name).parts : [];
      const added = part ?? { schema, isComponent: false };
      if (!parts.some((known) => known.schema === added.schema)) parts.push(added);
    }
    const name = values.length === 1 ? getRefName(values[0]) : undefined;
    return name === undefined ? { parts } : { parts, name };
  };
  /** OpenAPI 3.0 ignores what stands beside a `$ref`, 3.1 does not. */
  const hasSiblings = (schema: Schema) => !isVersion30 && Object.keys(schema).length > 1;

  const readUnion = (schema: Schema, keyword: Union["keyword"], active: Set<string>) => {
    const written = schema[keyword] as unknown[];
    const mapping =
      schema.discriminator === undefined
        ? findInheritedMapping(
            hierarchies,
            ancestors,
            written.filter((branch) => !isNullType(branch)).map(getRefName),
          )
        : [...getMapping(schema, schemas)];
    const listed = new Set(written.flatMap((branch) => getRefName(branch) ?? []));
    const { propertyName } = isRecord(schema.discriminator) ? schema.discriminator : {};
    const announced = typeof propertyName === "string" ? { propertyName } : {};
    const branches: Branch[] = [];
    let isNullable = false;
    for (const branch of written) {
      if (isNullType(branch)) {
        isNullable = true;
        continue;
      }
      const name = getRefName(branch);
      const keys = mapping.flatMap(([key, item]) => (item === name ? [key] : []));
      const members = name === undefined ? undefined : hierarchies.get(name);
      if (name === undefined || members === undefined) {
        const use = toUse([branch]);
        const shape = keys.length > 0 ? undefined : read(use, active);
        if (shape?.union !== undefined) {
          // A union in a union: its types are types of the outer one.
          branches.push(...shape.union.branches);
          isNullable ||= shape.merged.isNullable;
          continue;
        }
        const item = { use, listed: use, isListed: true };
        if (keys.length === 0)
          branches.push({ ...item, ...(name === undefined ? {} : { name, ...announced }) });
        for (const key of keys) branches.push({ ...item, name, key });
        continue;
      }
      if (keys.length > 0) {
        for (const key of keys) branches.push(toMemberBranch({ name, key, isListed: true }));
      } else if (members.some((member) => member.name === name)) {
        branches.push(toMemberBranch({ name, isListed: true }));
      }
      for (const member of members) {
        if (!listed.has(member.name)) branches.push(toMemberBranch(member));
      }
    }
    return { union: { keyword, branches, propertyName }, isNullable };
  };

  const read = (use: TypeUse, active: Set<string> = new Set()): TypeShape | undefined => {
    const key = getKey(use);
    if (shapes.has(key)) return shapes.get(key);
    // A union that lists itself, or a type that inherits from itself.
    if (active.has(key)) return undefined;
    const found = readParts(use, new Set([...active, key]));
    const isNullable = use.isWithoutNull ? false : use.isNullable;
    const shape =
      found && isNullable !== undefined ? { ...found, merged: { ...found.merged, isNullable } } : found;
    shapes.set(key, shape);
    return shape;
  };

  const readParts = (use: TypeUse, active: Set<string>): TypeShape | undefined => {
    /** The schemas without their composition; a base type or a union is in `unions` instead. */
    const flat: Schema[] = [];
    const unions: { union: Union; isNullable: boolean; base?: string }[] = [];
    const seen = new Set<Schema>();
    let name = use.name;
    let isRead = true;

    const visitRef = (schema: Schema, isComponent: boolean): void => {
      const { $ref, ...siblings } = schema;
      if (hasSiblings(schema)) flat.push(siblings);
      const refName = getRefName(schema);
      const target = findTarget(document, String($ref));
      if (!isRecord(target)) {
        isRead = target === true && isRead;
        return;
      }
      const members = refName === undefined ? undefined : hierarchies.get(refName);
      if (!isComponent) name ??= refName;
      if (refName === undefined || members === undefined || isComponent) {
        visit(members === undefined ? target : omit(target, UNION, bases), true);
        return;
      }
      const discriminator = isRecord(target.discriminator) ? target.discriminator : {};
      const branches = members.map(toMemberBranch);
      const keyword = target.anyOf === undefined ? "oneOf" : "anyOf";
      const union: Union = { keyword, branches, propertyName: discriminator.propertyName };
      unions.push({ union, isNullable: allowsNull(target), base: refName });
    };
    const visit = (schema: Schema, isComponent: boolean): void => {
      if (seen.has(schema)) return;
      seen.add(schema);
      if ("$ref" in schema) {
        visitRef(schema, isComponent);
        return;
      }
      flat.push(omit(schema, COMPOSITION, owns));
      for (const item of Array.isArray(schema.allOf) ? schema.allOf : []) {
        if (isRecord(item)) visit(item, isComponent);
        else isRead = item === true && isRead;
      }
      for (const keyword of ["oneOf", "anyOf"] as const) {
        if (!Array.isArray(schema[keyword])) continue;
        unions.push(readUnion(schema, keyword, active));
      }
    };
    for (const { schema, isComponent } of use.parts) visit(schema, isComponent);
    // Which types two unions have in common cannot be said in general.
    if (!isRead || unions.length > 1) return undefined;

    const [found] = unions;
    const merged = mergeSchemas(flat);
    if (merged === undefined) return undefined;
    const named = name === undefined ? {} : { name };
    if (found === undefined) return { merged, ...named };
    if (found.union.branches.length === 0) return { merged: { ...merged, isNullable: true }, ...named };
    // What stands beside a union holds for each of its types.
    const beside = flat.filter(isConstraining).map((schema): Part => ({ schema, isComponent: true }));
    const annotations = pickAnnotations(merged.keywords);
    const add = (item: TypeUse): TypeUse =>
      beside.length === 0
        ? item
        : { ...item, parts: [...item.parts, ...beside.filter((part) => !item.parts.includes(part))] };
    const branches = found.union.branches.map((branch) => ({ ...branch, use: add(branch.use) }));
    const isNullable = found.isNullable || flat.some(allowsNull);
    const [only] = branches;
    if (branches.length === 1 && only !== undefined && only.key === undefined) {
      const shape = read(only.use, active);
      if (shape === undefined) return undefined;
      // A union of one type is how generators write a nullable reference.
      return {
        ...shape,
        merged: {
          ...shape.merged,
          keywords: { ...shape.merged.keywords, ...annotations },
          isNullable: isNullable || shape.merged.isNullable,
        },
      };
    }
    return {
      merged: { ...merged, isNullable },
      union: { ...found.union, branches },
      ...named,
      ...(found.base === undefined ? {} : { base: { name: found.base, own: add(getOwn(found.base)) } }),
    };
  };

  return { isVersion30, toUse, isBaseType: (name) => hierarchies.has(name), read, getKey };
}
