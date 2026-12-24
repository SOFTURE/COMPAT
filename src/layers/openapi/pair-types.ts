import { isDeepStrictEqual } from "node:util";
import {
  isAnyValue,
  isConstraining,
  isDocumentation,
  pickAnnotations,
  toVersion30Bounds,
} from "./merge-schemas.js";
import type { Branch, SchemaReader, TypeShape, TypeUse } from "./read-schemas.js";
import { getRefName, isRecord, SCHEMA_REF, type Schema } from "./schema-document.js";

/** A type that is new in a union: one the base did not have, or one the base announced by another key. */
export type AddedType = "new-type" | "new-key";

export type Both<T> = [base: T, revision: T];

/** The types of two specs as components that have the same name wherever oasdiff has to compare two types. */
export type TypePairs = {
  /** The schemas for the same place of both specs; `undefined` where only one spec has one. */
  pair(base: unknown, revision: unknown): Both<unknown>;
  components: Both<Record<string, unknown>>;
  /** What a report shows for the reference to a component written here. */
  names: Map<string, string>;
  /** Kinds of the types that are new in a union, by component name; without an entry oasdiff's own rating counts. */
  added: Map<string, AddedType>;
  /** Base types whose derived types only one of the specs names. */
  unmatched: Set<string>;
  /** The components that hold a schema as the spec writes it, because it could not be read, also further down. */
  findUnread(): Set<string>;
};

/** Stands for the type of a union whose types differ. */
const MIXED = "mixed";
const PREFIX = "compat__";
const REFERENCE = /#\/components\/schemas\/(compat__[\w.-]+)/g;

/** oasdiff 1.46 writes a change of a schema used in several places once, naming the schema: ``(shared schema: `X`, ...``. */
const SHARED_SCHEMA = /(shared schema: )`(compat__[\w.-]+)`/g;

/** Puts the names of the specs back into a text about the components. */
export const restoreNames = (text: string, names: ReadonlyMap<string, string>) =>
  text
    .replace(REFERENCE, (reference, name: string) => names.get(name) ?? reference)
    .replace(SHARED_SCHEMA, (shared, label: string, name: string) => {
      const restored = names.get(name);
      return restored === undefined ? shared : `${label}\`${restored.replace(SCHEMA_REF, "")}\``;
    });

const toRef = (name: string) => ({ $ref: `${SCHEMA_REF}${name}` });
/** oasdiff matches the types of a `oneOf` by their reference, so a name holds only what a reference can hold. */
const encodeName = (text: string) =>
  text.replace(/[^\w.-]/g, (char) => `_${char.codePointAt(0)?.toString(16)}_`);

/**
 * Pairs the types of two specs by the place that uses them, not by their names. In the components written here
 * every reference, `allOf`, nullable wrapper and base type is resolved, and a type of a union is known by its
 * discriminator key: oasdiff reads none of that and would call such a schema one of any type.
 */
export function createTypePairs(readers: Both<SchemaReader>): TypePairs {
  const components: Both<Record<string, unknown>> = [{}, {}];
  const names = new Map<string, string>();
  const added = new Map<string, AddedType>();
  const unmatched = new Set<string>();
  const unread = new Set<string>();
  const known = new Map<string, Both<unknown>>();
  let lastId = 0;

  /** Two specs of version 3.1 already have the notation of the merged schemas, and keep oasdiff's check ids for it. */
  const writeBounds = readers.some(({ isVersion30 }) => isVersion30)
    ? toVersion30Bounds
    : (keywords: Schema) => keywords;

  /**
   * Whether a type leaves open what it says about `null`: a type of any value allows it in 3.1. Between two 3.0 specs a
   * `nullable: true` that is gone is what the generator meant to say (`object?` in C#), unless the schema is `true`.
   */
  const isNullOpen = ({ merged, union }: TypeShape) =>
    union === undefined &&
    isAnyValue(merged) &&
    (!readers.every(({ isVersion30 }) => isVersion30) || Object.hasOwn(merged.keywords, "x-any-value"));

  const read = (side: 0 | 1, use: TypeUse | undefined) =>
    use === undefined ? undefined : readers[side].read(use);
  const pairLists = (base: unknown[] = [], revision: unknown[] = []) =>
    pairUses(
      base.length > 0 ? readers[0].toUse(base) : undefined,
      revision.length > 0 ? readers[1].toUse(revision) : undefined,
    );

  function pairUses(base: TypeUse | undefined, revision: TypeUse | undefined): Both<unknown> {
    if (base === undefined && revision === undefined) return [undefined, undefined];
    const key = `${base ? readers[0].getKey(base) : ""} ${revision ? readers[1].getKey(revision) : ""}`;
    const existing = known.get(key);
    if (existing !== undefined) return existing;
    const shapes = alignNotation([read(0, base), read(1, revision)]);
    const [from, to] = shapes;
    if (base !== undefined && revision !== undefined && from !== undefined && to !== undefined) {
      const other = pairOwn(base, revision, from, to) ?? pairDifferentTypes(base, revision, from, to);
      if (other !== undefined) {
        known.set(key, other);
        return other;
      }
    }
    lastId += 1;
    const name = `${PREFIX}${lastId}`;
    const result: Both<unknown> = [base && toRef(name), revision && toRef(name)];
    // Known before its content is written, so that a type can use itself.
    known.set(key, result);
    const isUnread =
      (base !== undefined && from === undefined) || (revision !== undefined && to === undefined);
    if (isUnread) unread.add(name);
    const contents = isUnread
      ? [writeAsIs(base), writeAsIs(revision)]
      : from?.union !== undefined || to?.union !== undefined
        ? writeUnions([base, revision], shapes)
        : writePlain(shapes);
    for (const side of [0, 1] as const) {
      if (contents[side] !== undefined) components[side][name] = contents[side];
    }
    return result;
  }

  /** One spec lists types or values in a union, the other in `type` or `enum`: both are compared as such a list. */
  function alignNotation(shapes: Both<TypeShape | undefined>): Both<TypeShape | undefined> {
    const [from, to] = shapes;
    if (from === undefined || to === undefined || !from.union === !to.union) return shapes;
    return [toList(0, from), toList(1, to)];
  }

  /** A union of nothing but types (`string`, `integer`) or of values of one type as one schema; any other as it is. */
  function toList(side: 0 | 1, shape: TypeShape): TypeShape {
    if (shape.union === undefined || shape.base !== undefined) return shape;
    const types: string[] = [];
    const values: unknown[] = [];
    let listing = 0;
    for (const { use } of shape.union.branches) {
      const merged = read(side, use)?.merged;
      if (merged === undefined || merged.isNullable) return shape;
      const { type, enum: listed, ...rest } = merged.keywords;
      const isMore = Object.keys(rest).some((keyword) => !isDocumentation(keyword));
      const parts = [merged.properties.size, merged.required.size, merged.items.length, merged.values.length];
      if (typeof type !== "string" || isMore || parts.some((count) => count > 0)) return shape;
      types.push(type);
      if (Array.isArray(listed)) {
        values.push(...listed);
        listing += 1;
      }
    }
    const kinds = new Set(types);
    // A value that two types of a `oneOf` allow is not allowed at all.
    const isList =
      listing === 0 && kinds.size === types.length && !(kinds.has("integer") && kinds.has("number"));
    const isEnum = listing === types.length && kinds.size === 1 && new Set(values).size === values.length;
    if (!isList && !isEnum) return shape;
    const type = kinds.size === 1 ? types[0] : types;
    const { union: _union, merged, ...others } = shape;
    const keywords = { ...merged.keywords, type, ...(isEnum ? { enum: values } : {}) };
    return { ...others, merged: { ...merged, keywords } };
  }

  /** A base type whose derived types only one spec names is compared by what it has itself. */
  function pairOwn(
    base: TypeUse,
    revision: TypeUse,
    from: TypeShape,
    to: TypeShape,
  ): Both<unknown> | undefined {
    const [baseType, revisionType] = [from.base, to.base];
    if (baseType !== undefined && to.union === undefined && !readers[1].isBaseType(baseType.name)) {
      if (baseType.name !== to.name && !isSameType(baseType.own, revision)) return undefined;
      unmatched.add(baseType.name);
      return pairUses(baseType.own, revision);
    }
    if (revisionType !== undefined && from.union === undefined && !readers[0].isBaseType(revisionType.name)) {
      if (revisionType.name !== from.name && !isSameType(base, revisionType.own)) return undefined;
      unmatched.add(revisionType.name);
      return pairUses(base, revisionType.own);
    }
    return undefined;
  }

  /** A union that became a string, an array or a value of any type, or the reverse: there are no types to pair. */
  function pairDifferentTypes(
    base: TypeUse,
    revision: TypeUse,
    from: TypeShape,
    to: TypeShape,
  ): Both<unknown> | undefined {
    if (from.union === undefined && to.union === undefined) return undefined;
    const types = [getType(0, from), getType(1, to)];
    const isMixed = types.includes(MIXED);
    if (types[0] === types[1] || (isMixed && !types.includes(undefined))) return undefined;
    return [pairUses(base, undefined)[0], pairUses(undefined, revision)[1]];
  }

  /** The type that all values of a shape have, `mixed` for a union of several, `undefined` for a value of any type. */
  function getType(side: 0 | 1, shape: TypeShape): string | undefined {
    if (shape.union === undefined) {
      const { type } = shape.merged.keywords;
      return Array.isArray(type) ? MIXED : (type as string | undefined);
    }
    const types = new Set(
      shape.union.branches.map(({ use }) => {
        const branch = read(side, use);
        return branch === undefined ? MIXED : getType(side, branch);
      }),
    );
    return types.size === 1 ? [...types][0] : MIXED;
  }

  function writeAsIs(use: TypeUse | undefined): unknown {
    const schemas = use?.parts.map(({ schema }) => schema);
    if (use?.isNullable) return { nullable: true, allOf: schemas };
    return schemas?.length === 1 ? schemas[0] : schemas && { allOf: schemas };
  }

  function writePlain([from, to]: Both<TypeShape | undefined>): Both<unknown> {
    const properties: Both<[string, unknown][]> = [[], []];
    const propertyNames = new Set([
      ...(from?.merged.properties.keys() ?? []),
      ...(to?.merged.properties.keys() ?? []),
    ]);
    for (const name of propertyNames) {
      const pair = pairLists(from?.merged.properties.get(name), to?.merged.properties.get(name));
      for (const side of [0, 1] as const)
        if (pair[side] !== undefined) properties[side].push([name, pair[side]]);
    }
    const items = pairLists(from?.merged.items, to?.merged.items);
    const values = pairLists(from?.merged.values, to?.merged.values);
    const isOpen = [from, to].map((shape) => shape !== undefined && isNullOpen(shape));
    return [from, to].map((shape, side) => {
      if (shape === undefined) return undefined;
      const { keywords, required } = shape.merged;
      // A type of any value says about `null` what the other one says.
      const nullSource = isOpen[side] ? (isOpen[1 - side] ? undefined : [from, to][1 - side]) : shape;
      const isNullable = nullSource?.merged.isNullable === true;
      return {
        ...writeBounds(keywords),
        ...(isNullable ? { nullable: true } : {}),
        ...(required.size > 0 ? { required: [...required] } : {}),
        ...(properties[side as 0 | 1].length > 0
          ? { properties: Object.fromEntries(properties[side as 0 | 1]) }
          : {}),
        ...(items[side as 0 | 1] === undefined ? {} : { items: items[side as 0 | 1] }),
        ...(values[side as 0 | 1] === undefined ? {} : { additionalProperties: values[side as 0 | 1] }),
      };
    }) as Both<unknown>;
  }

  function writeUnions(uses: Both<TypeUse | undefined>, shapes: Both<TypeShape | undefined>): Both<unknown> {
    const toBranches = (side: 0 | 1): Branch[] | undefined => {
      const [use, shape] = [uses[side], shapes[side]];
      if (use === undefined || shape === undefined) return undefined;
      return (
        shape.union?.branches ?? [
          {
            use: { ...use, isWithoutNull: true },
            listed: use,
            isListed: true,
            ...(shape.name === undefined ? {} : { name: shape.name }),
          },
        ]
      );
    };
    const [from, to] = [toBranches(0), toBranches(1)];
    const keyword = shapes[1]?.union?.keyword ?? shapes[0]?.union?.keyword ?? "oneOf";
    const lists =
      from === undefined || to === undefined ? writeAlone(from, to) : pairBranches(from, to, shapes);
    return ([0, 1] as const).map((side) => {
      const shape = shapes[side];
      if (shape === undefined) return undefined;
      const type = getType(side, shape);
      const propertyName = shape.union?.propertyName;
      return {
        ...pickAnnotations(shape.merged.keywords),
        ...(type === undefined || type === MIXED ? {} : { type }),
        ...(shape.merged.isNullable ? { nullable: true } : {}),
        [keyword]: lists[side],
        ...(typeof propertyName === "string" ? { discriminator: { propertyName } } : {}),
      };
    }) as Both<unknown>;
  }

  /** A union at a place that only one spec has, or that could not be paired: its types are known by name and key. */
  function writeAlone(from: Branch[] | undefined, to: Branch[] | undefined): Both<unknown[]> {
    return [from, to].map((branches = [], side) =>
      branches.map((branch, index) => addAlias(side as 0 | 1, branch, index, "")),
    ) as Both<unknown[]>;
  }

  function addAlias(side: 0 | 1, branch: Branch, index: number, mark: string): Schema {
    const [base, revision] = side === 0 ? pairUses(branch.use, undefined) : pairUses(undefined, branch.use);
    const target = side === 0 ? base : revision;
    let alias = `${PREFIX}${mark}_${encodeName(branch.name ?? `${index}`)}__${encodeName(branch.key ?? "")}`;
    if (!isDeepStrictEqual(components[side][alias] ?? target, target)) {
      lastId += 1;
      alias = `${alias}__${lastId}`;
    }
    components[side][alias] = target;
    names.set(alias, describe(branch, index));
    return toRef(alias);
  }

  const describe = ({ name }: Branch, index: number) =>
    name === undefined ? `subschema #${index + 1}` : `${SCHEMA_REF}${name}`;

  function pairBranches(from: Branch[], to: Branch[], shapes: Both<TypeShape | undefined>): Both<unknown[]> {
    const matches = matchBranches(from, to, [shapes[0]?.base?.name, shapes[1]?.base?.name]);
    const lists: Both<Map<string, unknown>> = [new Map(), new Map()];
    const add = (side: 0 | 1, ref: unknown) => lists[side].set(getRefName(ref) ?? "", ref);
    for (const [base, revision] of matches) {
      const pair = pairUses(base.use, revision.use);
      let name = getRefName(pair[0]);
      if (name === undefined || name !== getRefName(pair[1])) {
        lastId += 1;
        name = `${PREFIX}${lastId}`;
        for (const side of [0, 1] as const) components[side][name] = pair[side];
      }
      names.set(name, describe(revision, to.indexOf(revision)));
      add(0, toRef(name));
      add(1, toRef(name));
    }
    const lost = from.filter((branch) => !matches.has(branch));
    const matched = new Set(matches.values());
    for (const branch of lost) add(0, addAlias(0, branch, from.indexOf(branch), "gone"));
    // What is new belongs to the same types only when something of them stayed.
    const isSameUnion =
      shapes[0]?.union !== undefined &&
      (matches.size > 0 || (shapes[0].base !== undefined && shapes[0].base.name === shapes[1]?.base?.name));
    for (const branch of to.filter((item) => !matched.has(item))) {
      const kind = isSameUnion ? getKind(branch, from, lost) : undefined;
      const ref = addAlias(1, branch, to.indexOf(branch), `new-${kind ?? ""}`);
      const name = getRefName(ref);
      if (kind !== undefined && name !== undefined) added.set(name, kind);
      add(1, ref);
    }
    return [[...lists[0].values()], [...lists[1].values()]];
  }

  function getKind(branch: Branch, from: Branch[], lost: Branch[]): AddedType | undefined {
    const hasSameName = (other: Branch) => branch.name !== undefined && branch.name === other.name;
    const isMoved = lost.some(
      (other) => other.key !== undefined && (hasSameName(other) || isSameBranch(other, branch)),
    );
    if (branch.key !== undefined && isMoved) return "new-key";
    // A type that the base names already got one more key.
    return !branch.isListed || from.some(hasSameName) ? "new-type" : undefined;
  }

  /** The types of two unions that are the same one: by key, else by name, else by content. */
  function matchBranches(
    from: Branch[],
    to: Branch[],
    baseTypes: Both<string | undefined>,
  ): Map<Branch, Branch> {
    const matches = new Map<Branch, Branch>();
    const matched = new Set<Branch>();
    const match = (isMatch: (base: Branch, revision: Branch) => boolean) => {
      for (const base of from) {
        if (matches.has(base)) continue;
        const revision = to.find((item) => !matched.has(item) && isMatch(base, item));
        if (revision === undefined) continue;
        matches.set(base, revision);
        matched.add(revision);
      }
    };
    const isKeyless = (base: Branch, revision: Branch) =>
      base.key === undefined || revision.key === undefined;
    match((base, revision) => base.key !== undefined && base.key === revision.key);
    match(
      (base, revision) => isKeyless(base, revision) && base.name !== undefined && base.name === revision.name,
    );
    // A base type that is one of its own values, whatever it is called now.
    const isBaseType = ({ name }: Branch, side: 0 | 1) => name !== undefined && name === baseTypes[side];
    match((base, revision) => isKeyless(base, revision) && isBaseType(base, 0) && isBaseType(revision, 1));
    match(
      (base, revision) =>
        isKeyless(base, revision) && hasSameKey(base, revision) && isSameBranch(base, revision),
    );
    const [inline, others] = [from, to].map((branches) =>
      branches.filter((item) => item.name === undefined && !matches.has(item) && !matched.has(item)),
    );
    // One unnamed type changed on each side: nothing else can have become of it.
    if (inline?.length === 1 && others?.length === 1)
      match((base, revision) => base === inline[0] && revision === others[0]);
    return matches;
  }

  /** Whether two types of a union say the same, also when only what stands beside the union changed. */
  const isSameBranch = (base: Branch, revision: Branch) =>
    isSameType(base.listed, revision.listed) || isSameType(base.use, revision.use);

  /** Whether the discriminator may announce both types by the same value; without one there is nothing to compare. */
  function hasSameKey(base: Branch, revision: Branch): boolean {
    const [from, to] = [getKey(0, base), getKey(1, revision)];
    return from === undefined || to === undefined || from === to;
  }

  /** The value that announces a type: its key, else the only value of the property itself, else the name of the type. */
  function getKey(side: 0 | 1, { use, name, key, propertyName }: Branch): string | undefined {
    if (key !== undefined || propertyName === undefined) return key;
    const property = read(side, use)?.merged.properties.get(propertyName);
    const { enum: values } = (property && read(side, readers[side].toUse(property))?.merged.keywords) ?? {};
    const listed = Array.isArray(values) ? values.map(String) : [];
    if (listed.length === 0 || (name !== undefined && listed.includes(name))) return name;
    return listed.length === 1 ? listed[0] : undefined;
  }

  /** Whether two types say the same, whatever their names and descriptions are. */
  function isSameType(base: TypeUse, revision: TypeUse, assumed: Set<string> = new Set()): boolean {
    const key = `${readers[0].getKey(base)} ${readers[1].getKey(revision)}`;
    // A type that uses itself is the same as long as everything else is.
    if (assumed.has(key)) return true;
    assumed.add(key);
    const [from, to] = [read(0, base), read(1, revision)];
    if (from === undefined || to === undefined) return false;
    if (!isDeepStrictEqual(getFacts(from), getFacts(to))) return false;
    const isSameList = (a: unknown[] = [], b: unknown[] = []) =>
      a.length === 0 || b.length === 0
        ? a.length === b.length
        : isSameType(readers[0].toUse(a), readers[1].toUse(b), assumed);
    return (
      isSameList(from.merged.items, to.merged.items) &&
      isSameList(pickLimiting(from.merged.values), pickLimiting(to.merged.values)) &&
      [...from.merged.properties].every(([name, parts]) =>
        isSameList(parts, to.merged.properties.get(name)),
      ) &&
      (from.union?.branches ?? []).every((branch, index) => {
        const other = to.union?.branches[index];
        return other !== undefined && isSameType(branch.use, other.use, assumed);
      })
    );
  }

  /** The schemas of map values that say anything; a map of any value is the same as an object that is not closed. */
  const pickLimiting = (values: unknown[]) =>
    values.filter((value) => value !== true && !(isRecord(value) && !isConstraining(value)));

  /** What a type says apart from the types it uses. */
  function getFacts(shape: TypeShape): unknown {
    const { merged, union } = shape;
    return {
      keywords: Object.fromEntries(
        Object.entries(merged.keywords).filter(([keyword]) => !isDocumentation(keyword)),
      ),
      isNullable: merged.isNullable && !isNullOpen(shape),
      required: [...merged.required].sort(),
      properties: [...merged.properties.keys()].sort(),
      types: union?.branches.length,
    };
  }

  function findUnread(): Set<string> {
    const found = new Set(unread);
    if (found.size === 0) return found;
    const users = new Map<string, Set<string>>();
    for (const [name, content] of components.flatMap((side) => Object.entries(side))) {
      if (unread.has(name)) continue;
      for (const [, used] of JSON.stringify(content).matchAll(REFERENCE)) {
        if (used !== undefined) users.set(used, (users.get(used) ?? new Set()).add(name));
      }
    }
    // A set grows while it is read, so this reaches every user of a user.
    for (const name of found) for (const user of users.get(name) ?? []) found.add(user);
    return found;
  }

  return {
    pair: (base, revision) =>
      pairLists(base === undefined ? [] : [base], revision === undefined ? [] : [revision]),
    components,
    names,
    added,
    unmatched,
    findUnread,
  };
}
