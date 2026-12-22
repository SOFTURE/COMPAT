import type { FindingClass } from "../../model/finding.js";
import { compareEnums, type EnumStorage } from "../persisted-enums/compare-enums.js";
import type { EnumChangeId } from "../persisted-enums/config.js";
import { CSHARP_NAME, CSHARP_NAME_PART } from "../persisted-enums/tokenize.js";
import type { ContractEnum, ContractProperty, ContractType } from "./parse-contracts.js";
import {
  alignTypeNames,
  createTypeResolver,
  replaceTypeNames,
  splitTypeArguments,
  toDottedName,
} from "./resolve-types.js";

export type Site = { path: string; line: number };

/** A contract type found in one file of one configured source. */
export type LocatedType = {
  source: string;
  path: string;
  type: ContractType;
  /** Every base type and interface, also through others the sources declare; set by `buildContractIndex`. */
  bases?: Bases;
  /** Members (by wire key) that the message has only if a base type of several meanings is one of these types. */
  unsure?: Unsure;
};

type Unsure = ReadonlyMap<string, ReadonlySet<string>>;

/** Base types by full name where the sources declare them, else as written, with their type arguments. */
type Bases = {
  /** One per entry of `ContractType.baseTypes`. */
  direct: string[];
  all: ReadonlySet<string>;
  /** The full names of those that the sources declare. */
  declared: ReadonlySet<string>;
};

export type LocatedEnum = { source: string; path: string; storage: EnumStorage; contract: ContractEnum };

/** One ref's contracts by identity, with inherited properties flattened in. */
export type ContractIndex = {
  /** By identity: the `[MessageUrn]` when set, else the full name. */
  types: Map<string, LocatedType>;
  enums: Map<string, LocatedEnum>;
  /** Types that cannot be compared, for example a full name declared twice without `partial`. */
  failures: string[];
  /** Type names that may mean several types of the sources. */
  notes: string[];
};

export type ContractChangeId =
  | "message-added"
  | "message-removed"
  | "message-renamed"
  | "message-entity-name-changed"
  | "message-base-added"
  | "message-base-removed"
  | "message-property-added"
  | "message-property-removed"
  | "message-property-type-changed"
  | "message-property-nullability-changed"
  | "message-property-required"
  | "queue-added"
  | "queue-removed"
  | "message-consumer-moved"
  | "message-consumer-removed"
  | EnumChangeId;

export type ContractChange = {
  id: ContractChangeId;
  class: FindingClass;
  /** The source the change belongs to (the revision's for a rename). */
  scope: string;
  subject: string;
  message: string;
  base?: Site;
  revision?: Site;
};

const getIdentity = (type: ContractType) => type.urn ?? type.fullName;

const getWireKey = (property: ContractProperty) => property.wireName.toLowerCase();

type Flattened = {
  type: ContractType;
  bases: Bases;
  /** Members of the type and of its base classes that hide those of the same C# name above them. */
  hidden: Hidden;
  unsure: Unsure;
};

/** `all` hides a member of any base type, `ofInterfaces` only one that an interface declares. */
type Hidden = { all: ReadonlySet<string>; ofInterfaces: ReadonlySet<string> };

/** Merges partial declarations, rejects other duplicates and flattens base types declared in the sources. */
export function buildContractIndex(types: LocatedType[], enums: LocatedEnum[]): ContractIndex {
  const failures: string[] = [];
  const byFullName = new Map<string, LocatedType[]>();
  for (const located of types) {
    byFullName.set(located.type.fullName, [...(byFullName.get(located.type.fullName) ?? []), located]);
  }
  const merged = new Map<string, LocatedType>();
  for (const [fullName, declarations] of byFullName) {
    const first = declarations[0] as LocatedType;
    if (declarations.length === 1) {
      merged.set(fullName, first);
      continue;
    }
    if (!declarations.every((located) => located.type.isPartial)) {
      const places = declarations.map((located) => `${located.path}:${located.type.line}`).join(", ");
      failures.push(`"${fullName}" is declared more than once without partial (${places})`);
      continue;
    }
    const ignored = declarations.flatMap((located) => located.type.offWire.names);
    const properties = new Map<string, ContractProperty>();
    for (const located of declarations) {
      for (const property of located.type.properties) {
        // One part ignores what another one only names as a positional parameter.
        if (!ignored.includes(property.name) && !properties.has(getWireKey(property)))
          properties.set(getWireKey(property), property);
      }
    }
    merged.set(fullName, {
      ...first,
      type: {
        ...first.type,
        urn: declarations.find((located) => located.type.urn !== null)?.type.urn ?? null,
        entityName: declarations.find((located) => located.type.entityName !== null)?.type.entityName ?? null,
        baseTypes: [...new Set(declarations.flatMap((located) => located.type.baseTypes))],
        properties: [...properties.values()],
        offWire: {
          names: ignored,
          explicit: declarations.flatMap((located) => located.type.offWire.explicit),
        },
      },
    });
  }

  const resolveName = createTypeResolver([
    ...merged.keys(),
    ...enums.map(({ contract }) => contract.fullName),
  ]);
  const severalMeanings = new Map<string, number>();
  /** What a type name in a declaration means; counts the names that may mean several types. */
  const resolve = (written: { name: string; arity: number }, type: ContractType) => {
    const meaning = resolveName(written, type);
    if (meaning !== undefined && "ambiguous" in meaning) {
      const text = `"${written.name}" may mean ${meaning.ambiguous.join(" or ")}`;
      severalMeanings.set(text, (severalMeanings.get(text) ?? 0) + 1);
    }
    return meaning;
  };
  const writeInFull = (text: string, type: ContractType) =>
    replaceTypeNames(text, (written) => {
      if (type.typeParameters.includes(written.name)) return written.name;
      const meaning = resolve(written, type);
      return meaning !== undefined && "fullName" in meaning ? toDottedName(meaning.fullName) : written.name;
    });

  const flattened = new Map<string, Flattened>();
  /** How often a type was left out because it is being read: what was read without it is not the whole type. */
  let cuts = 0;
  const flatten = (located: LocatedType, visiting: Set<string>): Flattened => {
    const known = flattened.get(located.type.fullName);
    if (known !== undefined) return known;
    const cutsBefore = cuts;
    visiting.add(located.type.fullName);
    const properties = new Map(
      located.type.properties.map((property) => [
        getWireKey(property),
        { ...property, fullType: writeInFull(property.type, located.type) },
      ]),
    );
    const hidden = {
      all: new Set([...located.type.properties.map(({ name }) => name), ...located.type.offWire.names]),
      // In an interface it is a default that a class may still replace with a public member.
      ofInterfaces: new Set(located.type.kind === "interface" ? [] : located.type.offWire.explicit),
    };
    const direct: string[] = [];
    const all = new Set<string>();
    const declared = new Set<string>();
    const unsure = new Map<string, Set<string>>();
    const addUnsure = (key: string, meanings: Iterable<string>) =>
      unsure.set(key, new Set([...(unsure.get(key) ?? []), ...meanings]));
    // What the derived type does with a member decides its place on the wire, also under another wire name.
    const isHidden = ({ name }: ContractProperty, isInterface: boolean) =>
      hidden.all.has(name) || (isInterface && hidden.ofInterfaces.has(name));
    const inherit = (base: LocatedType, baseType: string, fullBase: string) => {
      const isInterface = base.type.kind === "interface";
      const fill = createTypeFiller(base.type.typeParameters, baseType);
      const fillInFull = createTypeFiller(base.type.typeParameters, fullBase);
      const { type, bases, hidden: above, unsure: unsureAbove } = flatten(base, visiting);
      for (const name of bases.all) all.add(fillInFull(name));
      for (const name of bases.declared) declared.add(name);
      for (const [key, meanings] of unsureAbove) addUnsure(key, meanings);
      for (const inherited of type.properties) {
        if (isHidden(inherited, isInterface)) continue;
        const { fullType = inherited.type } = inherited;
        const property = { ...inherited, type: fill(inherited.type), fullType: fillInFull(fullType) };
        if (!properties.has(getWireKey(property))) properties.set(getWireKey(property), property);
      }
      if (isInterface) return;
      // A base class implements the interfaces next to it in the list.
      for (const name of above.all) hidden.all.add(name);
      for (const name of above.ofInterfaces) hidden.ofInterfaces.add(name);
    };
    const interfaces: [LocatedType, string, string][] = [];
    const doubtful: LocatedType[] = [];
    for (const baseType of located.type.baseTypes) {
      const fullBase = writeInFull(baseType, located.type);
      direct.push(fullBase);
      all.add(fullBase);
      const [head] = baseType.split("<") as [string];
      const arity = baseType === head ? 0 : splitTypeArguments(baseType.slice(head.length)).length;
      const meaning = resolveName({ name: head.replace(/\?$/, ""), arity }, located.type);
      if (meaning === undefined) continue;
      if ("ambiguous" in meaning) {
        doubtful.push(...meaning.ambiguous.flatMap((fullName) => merged.get(fullName) ?? []));
        continue;
      }
      declared.add(meaning.fullName);
      const base = merged.get(meaning.fullName);
      if (base === undefined) continue;
      if (visiting.has(meaning.fullName)) {
        cuts++;
        continue;
      }
      if (base.type.kind === "interface") interfaces.push([base, baseType, fullBase]);
      else inherit(base, baseType, fullBase);
    }
    for (const [base, baseType, fullBase] of interfaces) inherit(base, baseType, fullBase);
    for (const { type } of doubtful) {
      const candidate = merged.get(type.fullName);
      if (candidate === undefined) continue;
      if (visiting.has(type.fullName)) {
        cuts++;
        continue;
      }
      for (const property of flatten(candidate, visiting).type.properties) {
        if (!isHidden(property, type.kind === "interface")) addUnsure(getWireKey(property), [type.fullName]);
      }
    }
    for (const key of properties.keys()) unsure.delete(key);
    visiting.delete(located.type.fullName);
    const result = {
      type: { ...located.type, properties: [...properties.values()] },
      bases: { direct, all, declared },
      hidden,
      unsure,
    };
    if (cuts === cutsBefore || visiting.size === 0) flattened.set(located.type.fullName, result);
    return result;
  };

  const index: ContractIndex = { types: new Map(), enums: new Map(), failures, notes: [] };
  for (const located of merged.values()) {
    const { type, bases, unsure } = flatten(located, new Set());
    const identity = getIdentity(type);
    const other = index.types.get(identity);
    if (other !== undefined) {
      failures.push(
        `"${type.fullName}" and "${other.type.fullName}" share the message identity "${identity}" (${other.path}, ${located.path})`,
      );
      continue;
    }
    index.types.set(identity, { ...located, type, bases, unsure });
  }
  index.notes = [...severalMeanings].map(
    ([text, count]) =>
      `${text} in ${count} place(s): no \`using\` in the files of the sources tells which, so members of a base type of that name are not compared; let \`files\` also match the file with the \`global using\``,
  );
  for (const located of enums) {
    const other = index.enums.get(located.contract.fullName);
    if (other !== undefined) {
      failures.push(
        `enum "${located.contract.fullName}" is declared more than once (${other.path}, ${located.path})`,
      );
      continue;
    }
    index.enums.set(located.contract.fullName, located);
  }
  return index;
}

/** A name that is no part of a qualified one, and the `?` behind it. */
const PLAIN_NAME = new RegExp(
  `(?<![${CSHARP_NAME_PART}.])${CSHARP_NAME}(?![${CSHARP_NAME_PART}.])(\\??)`,
  "g",
);
const QUALIFIED_NAME = new RegExp(`${CSHARP_NAME}(?:\\.${CSHARP_NAME})+`, "g");
const NAME_CHARACTER = new RegExp(`[${CSHARP_NAME_PART}]`);

/** Writes the type arguments of a base type into the types of its properties: `T` as `Order` for `Envelope<Order>`. */
function createTypeFiller(parameters: readonly string[], baseType: string): (type: string) => string {
  const start = baseType.indexOf("<");
  if (parameters.length === 0 || start === -1) return (type) => type;
  return createNameFiller(parameters, splitTypeArguments(baseType.slice(start)));
}

/** Writes each argument for the name of its parameter; all at once, so an argument named like a parameter stays. */
function createNameFiller(
  parameters: readonly string[],
  given: readonly (string | undefined)[],
): (type: string) => string {
  const names = new Map(parameters.map((parameter, at) => [parameter, given[at]]));
  return (type) =>
    type.replace(PLAIN_NAME, (written: string, mark: string) => {
      const argument = names.get(written.slice(0, written.length - mark.length));
      return argument === undefined
        ? written
        : argument.replace(/\?$/, "") + (argument.endsWith("?") ? "?" : mark);
    });
}

/** Compares the contracts of the two refs. Pure: the layer turns the changes into findings. */
export function compareContracts(base: ContractIndex, revision: ContractIndex): ContractChange[] {
  const changes: ContractChange[] = [];
  const removed = [...base.types.entries()].filter(([identity]) => !revision.types.has(identity));
  const added = [...revision.types.entries()].filter(([identity]) => !base.types.has(identity));
  const pairs = pairRenames(
    removed.map(([, located]) => located),
    added.map(([, located]) => located),
  );
  const paired = new Set(pairs.values());
  const kinds = collectTypeKinds(base, revision);
  const simplify = createSimplifier(base, revision, findMovedTypes(base, revision, pairs));

  for (const [identity, old] of base.types) {
    const current = revision.types.get(identity) ?? pairs.get(old);
    if (current === undefined) {
      changes.push({
        id: "message-removed",
        class: "needs-action",
        scope: old.source,
        subject: old.type.fullName,
        message:
          "the type is gone from the revision; drain its queues before the deploy, because messages the base build published can no longer be consumed",
        base: { path: old.path, line: old.type.line },
      });
      continue;
    }
    if (!revision.types.has(identity)) {
      changes.push({
        id: "message-renamed",
        class: "breaking",
        scope: current.source,
        subject: `${old.type.fullName} -> ${current.type.fullName}`,
        message:
          "the message identity (URN) changed: messages in flight and messages from the other build are no longer delivered to its consumers",
        base: { path: old.path, line: old.type.line },
        revision: { path: current.path, line: current.type.line },
      });
    }
    changes.push(...compareType(old, current, { kinds, simplify }));
  }
  for (const [, located] of added) {
    if (paired.has(located)) continue;
    changes.push({
      id: "message-added",
      class: "safe",
      scope: located.source,
      subject: located.type.fullName,
      message: "the type is new in the revision; no message of the base build uses it",
      revision: { path: located.path, line: located.type.line },
    });
  }
  changes.push(...compareEnumIndexes(base, revision));
  return changes;
}

/**
 * Pairs a removed type with an added one when they are the only ones with that simple name, or
 * else the only ones with that non-empty wire shape (a type moved to another namespace).
 */
function pairRenames(removed: LocatedType[], added: LocatedType[]): Map<LocatedType, LocatedType> {
  const pairs = new Map<LocatedType, LocatedType>();
  const tryPair = (getKey: (located: LocatedType) => string | null) => {
    const group = (list: LocatedType[]) => {
      const groups = new Map<string, LocatedType[]>();
      for (const located of list) {
        const key = getKey(located);
        if (key !== null) groups.set(key, [...(groups.get(key) ?? []), located]);
      }
      return groups;
    };
    const pairedAdded = new Set(pairs.values());
    const removedGroups = group(removed.filter((located) => !pairs.has(located)));
    const addedGroups = group(added.filter((located) => !pairedAdded.has(located)));
    for (const [key, olds] of removedGroups) {
      const news = addedGroups.get(key);
      if (olds.length === 1 && news?.length === 1) pairs.set(olds[0] as LocatedType, news[0] as LocatedType);
    }
  };
  tryPair((located) => located.type.simpleName);
  tryPair((located) =>
    located.type.properties.length === 0
      ? null
      : located.type.properties
          .map((property) => `${getWireKey(property)}:${property.type}`)
          .sort()
          .join(";"),
  );
  return pairs;
}

/**
 * Types and enums that only moved to another namespace, by their name at the base. The move of a type has a finding of
 * its own, and an enum travels without its name, so a property of that type did not change.
 */
function findMovedTypes(
  base: ContractIndex,
  revision: ContractIndex,
  pairs: ReadonlyMap<LocatedType, LocatedType>,
): Map<string, string> {
  const moved = new Map<string, string>();
  for (const [{ type }, { type: next }] of pairs) {
    if (type.simpleName === next.simpleName)
      moved.set(toDottedName(type.fullName), toDottedName(next.fullName));
  }
  const getSimpleName = (fullName: string) => fullName.split(/[.+]/).at(-1);
  const removed = [...base.enums.keys()].filter((fullName) => !revision.enums.has(fullName));
  const added = [...revision.enums.keys()].filter((fullName) => !base.enums.has(fullName));
  for (const fullName of removed) {
    const isNamesake = (other: string) => getSimpleName(other) === getSimpleName(fullName);
    const [next, ...others] = added.filter(isNamesake);
    const isOnly = others.length === 0 && removed.filter(isNamesake).length === 1;
    if (next !== undefined && isOnly) moved.set(toDottedName(fullName), toDottedName(next));
  }
  return moved;
}

const stripNullable = (type: string) => type.replace(/\?$/, "");

/** Writes the types of one contract side with their simple names, where these leave no doubt. */
type SimplifyType = (type: string) => string;

/**
 * Drops the namespace or outer type of a name (`Acme.Messages.Address` as `Address`) when each ref declares at most
 * one type of that simple name and it is the one named, so writing a type out in full changes nothing. Of several types
 * of that name, one that moved is written with its new name.
 */
function createSimplifier(
  base: ContractIndex,
  revision: ContractIndex,
  moved: ReadonlyMap<string, string>,
): SimplifyType {
  const collect = (index: ContractIndex) => {
    const names = new Map<string, Set<string>>();
    const fullNames = [...[...index.types.values()].map(({ type }) => type.fullName), ...index.enums.keys()];
    for (const fullName of fullNames) {
      const name = fullName.replace(/`\d+/g, "").replaceAll("+", ".");
      const simple = name.slice(name.lastIndexOf(".") + 1);
      names.set(simple, (names.get(simple) ?? new Set()).add(name));
    }
    return names;
  };
  const sides = [collect(base), collect(revision)];
  return (type) =>
    type.replace(QUALIFIED_NAME, (written) => {
      const simple = written.slice(written.lastIndexOf(".") + 1);
      const declared = sides.map((names) => [...(names.get(simple) ?? [])]);
      const isOnly = declared.every((names) => names.length <= 1);
      const isNamed = declared.flat().some((name) => name === written || name.endsWith(`.${written}`));
      return isOnly && isNamed ? simple : (moved.get(written) ?? written);
    });
}

type TypeKind = "value" | "reference";

/** Value types by normalized name: the C# keywords and the BCL structs a message usually carries. */
const VALUE_TYPES = new Set([
  "bool",
  "byte",
  "sbyte",
  "char",
  "short",
  "ushort",
  "int",
  "uint",
  "long",
  "ulong",
  "nint",
  "nuint",
  "float",
  "double",
  "decimal",
  "DateTime",
  "DateTimeOffset",
  "DateOnly",
  "TimeOnly",
  "TimeSpan",
  "Guid",
  "Half",
  "Int128",
  "UInt128",
]);

const REFERENCE_TYPES = new Set(["string", "object", "dynamic", "Uri", "Version"]);

/** Generic types that are structs; any other generic type is read as a class or interface. */
const GENERIC_VALUE_TYPES = new Set(["ValueTuple", "KeyValuePair", "Nullable", "Memory", "ReadOnlyMemory"]);

/**
 * Kinds of the types declared in the sources of both refs, by simple name without arity.
 * A name declared with both kinds is left out, so it reads as unknown.
 */
function collectTypeKinds(base: ContractIndex, revision: ContractIndex): Map<string, TypeKind | null> {
  const kinds = new Map<string, TypeKind | null>();
  const add = (fullName: string, kind: TypeKind) => {
    const name = fullName.split(/[.+]/).at(-1)?.replace(/`\d+$/, "") ?? fullName;
    const known = kinds.get(name);
    kinds.set(name, known === undefined || known === kind ? kind : null);
  };
  for (const index of [base, revision]) {
    for (const { type } of index.types.values()) {
      add(type.fullName, type.kind === "struct" || type.kind === "record struct" ? "value" : "reference");
    }
    for (const fullName of index.enums.keys()) add(fullName, "value");
  }
  return kinds;
}

/** Whether a normalized type (without its trailing `?`) is a value or reference type; `null` when unknown. */
function getTypeKind(type: string, declared: Map<string, TypeKind | null>): TypeKind | null {
  if (type.startsWith("(")) return "value";
  if (type.endsWith("]")) return "reference";
  const genericStart = type.indexOf("<");
  const name = (genericStart === -1 ? type : type.slice(0, genericStart)).split(".").at(-1) ?? type;
  if (genericStart !== -1) return GENERIC_VALUE_TYPES.has(name) ? "value" : "reference";
  if (VALUE_TYPES.has(name)) return "value";
  if (REFERENCE_TYPES.has(name)) return "reference";
  return declared.get(name) ?? null;
}

/** The offset where the type that ends before `end` starts: `string`, `Ns.Money`, `List<int>`, `int[]`, `(int A, int B)`. */
function findTypeStart(text: string, end: number): number {
  const PAIRS: Record<string, string> = { ">": "<", "]": "[", ")": "(" };
  let start = end;
  for (;;) {
    const open = PAIRS[text[start - 1] ?? ""];
    if (open === undefined) break;
    const close = text[start - 1];
    let depth = 0;
    do {
      start--;
      if (text[start] === close) depth++;
      else if (text[start] === open) depth--;
    } while (depth > 0 && start > 0);
    if (open === "(") return start;
  }
  while (start > 0 && (text[start - 1] === "." || NAME_CHARACTER.test(text[start - 1] as string))) start--;
  return start;
}

/**
 * The type without the `?` of reference types inside it: `Dictionary<string, object?>` as
 * `Dictionary<string, object>`. Such a `?` is an annotation the compiler drops, so the wire type is the same. The `?`
 * of a value type (`List<int?>`), of a type of unknown kind and of the whole type stay.
 */
function dropInnerAnnotations(type: string, declared: Map<string, TypeKind | null>): string {
  let text = type;
  for (let index = text.indexOf("?"); index !== -1; index = text.indexOf("?", index)) {
    const isInner = index < text.length - 1;
    if (isInner && getTypeKind(text.slice(findTypeStart(text, index), index), declared) === "reference") {
      // `string?A` of a tuple is written `string A` without the annotation.
      const separator = NAME_CHARACTER.test(text[index + 1] as string) ? " " : "";
      text = text.slice(0, index) + separator + text.slice(index + 1);
    } else index++;
  }
  return text;
}

/** Interfaces of .NET that a type implements for its own code; MassTransit takes no type of `System` for a message. */
const SYSTEM_INTERFACES = new Set([
  "IAsyncDisposable",
  "ICloneable",
  "IComparable",
  "IDisposable",
  "IEquatable",
  "IFormattable",
]);

const NULLABILITY_RISKS: Record<TypeKind | "unknown", string> = {
  value: "a null sent by one build fails to deserialize or reads as a default in the other",
  reference:
    "a null sent by one build still deserializes in the other (nullable reference annotations are not enforced); code there that dereferences it throws",
  unknown:
    "a null sent by one build fails to deserialize or reads as a default in the other for a value type, and for a reference type deserializes but throws where code dereferences it",
};

function compareType(
  old: LocatedType,
  current: LocatedType,
  { kinds, simplify }: { kinds: Map<string, TypeKind | null>; simplify: SimplifyType },
): ContractChange[] {
  // `Envelope<T>` and `Envelope<TData>` are one type: the revision's parameters are read under their names at the base.
  const { typeParameters } = current.type;
  const isRenamed = typeParameters.join() !== old.type.typeParameters.join();
  const toBaseNames = isRenamed
    ? createNameFiller(typeParameters, old.type.typeParameters)
    : (type: string) => type;
  /** Both types as they are compared: a namespace that only one of them writes or lacks is no difference. */
  const toComparable = (type: string, ofRevision: string): [string, string] => [
    simplify(type),
    simplify(alignTypeNames(type, toBaseNames(ofRevision))),
  ];
  const isSameType = (type: string, ofRevision: string) => {
    const [atBase, atRevision] = toComparable(type, ofRevision);
    return atBase === atRevision;
  };
  const changes: ContractChange[] = [];
  const name = current.type.fullName;
  const scope = current.source;
  const typeSites = {
    base: { path: old.path, line: old.type.line },
    revision: { path: current.path, line: current.type.line },
  };
  if (old.type.entityName !== current.type.entityName) {
    changes.push({
      id: "message-entity-name-changed",
      class: "breaking",
      scope,
      subject: name,
      message: `[EntityName] changed from ${JSON.stringify(old.type.entityName)} to ${JSON.stringify(current.type.entityName)}: the builds publish to different exchanges`,
      ...typeSites,
    });
  }
  // A type that now stands between the message and `IEvent` keeps it an `IEvent`.
  const allAtBase = [...(old.bases?.all ?? [])];
  const allAtRevision = [...(current.bases?.all ?? [])];
  for (const [at, baseType] of old.type.baseTypes.entries()) {
    const full = old.bases?.direct[at] ?? baseType;
    if (isSystemInterface(full)) continue;
    if (allAtRevision.some((other) => isSameType(full, other))) continue;
    changes.push({
      id: "message-base-removed",
      class: "breaking",
      scope,
      subject: `${name} : ${baseType}`,
      message: `no longer derives from ${baseType}: consumers subscribed to ${baseType} stop receiving it`,
      ...typeSites,
    });
  }
  for (const [at, baseType] of current.type.baseTypes.entries()) {
    const full = current.bases?.direct[at] ?? baseType;
    if (isSystemInterface(full)) continue;
    if (allAtBase.some((other) => isSameType(other, full))) continue;
    changes.push({
      id: "message-base-added",
      class: "safe",
      scope,
      subject: `${name} : ${baseType}`,
      message: `now also derives from ${baseType}; only consumers of the revision subscribe to it through this type`,
      ...typeSites,
    });
  }

  const revisionProperties = new Map(
    current.type.properties.map((property) => [getWireKey(property), property]),
  );
  const baseProperties = new Map(old.type.properties.map((property) => [getWireKey(property), property]));
  for (const property of old.type.properties) {
    const site = { path: old.path, line: property.line };
    const next = revisionProperties.get(getWireKey(property));
    if (next === undefined) {
      const meanings = current.unsure?.get(getWireKey(property));
      if (derivesFromOne(old, meanings)) continue;
      changes.push({
        id: "message-property-removed",
        class: meanings === undefined ? "breaking" : "needs-action",
        scope,
        subject: `${name}.${property.name}`,
        message:
          meanings === undefined
            ? `"${property.wireName}" is no longer on the wire: consumers of the base build lose its value`
            : `"${property.wireName}" is on the wire only if the message still derives from ${[...meanings].join(" or ")}; the sources do not tell which type its base type means, so check it by hand`,
        base: site,
      });
      continue;
    }
    const revisionSite = { path: current.path, line: next.line };
    if (!property.isRequired && next.isRequired) {
      changes.push({
        id: "message-property-required",
        class: "breaking",
        scope,
        subject: `${name}.${next.name}`,
        message: `"${next.wireName}" became required: base-build messages that leave it out (null values are omitted) fail to deserialize in the revision`,
        base: site,
        revision: revisionSite,
      });
    }
    const [oldType, newType] = toComparable(property.fullType ?? property.type, next.fullType ?? next.type);
    if (oldType === newType) continue;
    const isWholeOnly = stripNullable(oldType) === stripNullable(newType);
    const isNullabilityOnly =
      isWholeOnly ||
      stripNullable(dropInnerAnnotations(oldType, kinds)) ===
        stripNullable(dropInnerAnnotations(newType, kinds));
    // A changed annotation inside the type is one of a reference type, whatever the type around it is.
    const risk = isWholeOnly ? (getTypeKind(stripNullable(next.type), kinds) ?? "unknown") : "reference";
    changes.push({
      id: isNullabilityOnly ? "message-property-nullability-changed" : "message-property-type-changed",
      class: isNullabilityOnly ? "rollback-risk" : "breaking",
      scope,
      subject: `${name}.${next.name}`,
      message: isNullabilityOnly
        ? `${property.type} -> ${next.type}: ${NULLABILITY_RISKS[risk]}`
        : `${property.type === next.type ? `${oldType} -> ${newType}` : `${property.type} -> ${next.type}`}: messages of one build may not deserialize in the other`,
      base: site,
      revision: revisionSite,
    });
  }
  for (const property of current.type.properties) {
    if (baseProperties.has(getWireKey(property))) continue;
    const meanings = old.unsure?.get(getWireKey(property));
    if (derivesFromOne(current, meanings)) continue;
    const added = classifyAddedProperty(property);
    changes.push({
      ...added,
      ...(meanings === undefined || added.class !== "breaking"
        ? {}
        : {
            class: "needs-action",
            message: `${added.message}, unless the base type of the message at the base is ${[...meanings].join(" or ")}; the sources do not tell, so check it by hand`,
          }),
      scope,
      subject: `${name}.${property.name}`,
      revision: { path: current.path, line: property.line },
    });
  }
  return changes;
}

/** Whether a base type is one of these; one the sources declare is written with its namespace. */
const isSystemInterface = (baseType: string) => SYSTEM_INTERFACES.has(baseType.replace(/<.*$/, ""));

/** Whether the message derives from a type that the base type of the other ref, which may mean several, may be. */
const derivesFromOne = ({ bases }: LocatedType, meanings: ReadonlySet<string> | undefined) =>
  [...(meanings ?? [])].some((fullName) => bases?.declared.has(fullName));

function classifyAddedProperty(property: ContractProperty): Pick<ContractChange, "id" | "class" | "message"> {
  const id = "message-property-added";
  if (property.isRequired) {
    return {
      id,
      class: "breaking",
      message: `"${property.wireName}" is required: messages of the base build lack it and fail to deserialize in the revision`,
    };
  }
  if (property.type.endsWith("?") || property.hasDefault) {
    return {
      id,
      class: "safe",
      message: `"${property.wireName}" is optional: the base build ignores it, and messages without it read as ${property.hasDefault ? "the default" : "null"}`,
    };
  }
  return {
    id,
    class: "rollback-risk",
    message: `"${property.wireName}" is neither nullable nor defaulted: messages of the base build lack it and read as default(${property.type}) in the revision`,
  };
}

/** Enums of the sources, compared with the persisted-enums rules under the source's storage. */
function compareEnumIndexes(base: ContractIndex, revision: ContractIndex): ContractChange[] {
  const changes: ContractChange[] = [];
  for (const [fullName, old] of base.enums) {
    const current = revision.enums.get(fullName);
    if (current === undefined) {
      changes.push({
        id: "enum-removed",
        class: "needs-action",
        scope: old.source,
        subject: fullName,
        message: "the enum is no longer declared; check that no message in flight still carries it",
        base: { path: old.path, line: old.contract.declaration.line },
      });
      continue;
    }
    for (const change of compareEnums({
      enumName: fullName,
      storage: current.storage,
      base: old.contract.declaration,
      revision: current.contract.declaration,
    })) {
      changes.push({
        id: change.id,
        class: change.class,
        scope: current.source,
        subject: change.subject,
        message: `${current.storage} serialization: ${change.message.replace(/\brows?\b/g, (word) => (word === "row" ? "message" : "messages"))}`,
        ...(change.base ? { base: { path: old.path, line: change.base.line } } : {}),
        ...(change.revision ? { revision: { path: current.path, line: change.revision.line } } : {}),
      });
    }
  }
  for (const [fullName, current] of revision.enums) {
    if (base.enums.has(fullName)) continue;
    changes.push({
      id: "enum-added",
      class: "safe",
      scope: current.source,
      subject: fullName,
      message: "the enum is new in the revision",
      revision: { path: current.path, line: current.contract.declaration.line },
    });
  }
  return changes;
}
