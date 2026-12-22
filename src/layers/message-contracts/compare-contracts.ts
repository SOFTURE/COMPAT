import type { FindingClass } from "../../model/finding.js";
import { compareEnums } from "../persisted-enums/compare-enums.js";
import type { EnumChangeId } from "../persisted-enums/config.js";
import { CSHARP_NAME, CSHARP_NAME_PART } from "../persisted-enums/tokenize.js";
import {
  type ContractIndex,
  createNameFiller,
  getDefaultEntityName,
  getWireKey,
  type LocatedEnum,
  type LocatedType,
  type Site,
} from "./build-contract-index.js";
import type { ContractProperty } from "./parse-contracts.js";
import { alignTypeNames, pairTypeNames, replaceWholeNames, toDottedName } from "./resolve-types.js";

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

const QUALIFIED_NAME = new RegExp(`${CSHARP_NAME}(?:\\.${CSHARP_NAME})+`, "g");
const NAME_CHARACTER = new RegExp(`[${CSHARP_NAME_PART}]`);

/** Compares the contracts of the two refs. Pure: the layer turns the changes into findings. */
export function compareContracts(base: ContractIndex, revision: ContractIndex): ContractChange[] {
  const changes: ContractChange[] = [];
  const [atBase, atRevision] = [collectWrittenUrns(base), collectWrittenUrns(revision)];
  const removed = [...base.types.entries()].filter(
    ([identity, old]) => !revision.types.has(identity) && !atRevision.has(getWrittenUrn(old)),
  );
  const added = [...revision.types.entries()].filter(
    ([identity, current]) => !base.types.has(identity) && !atBase.has(getWrittenUrn(current)),
  );
  const pairs = pairRenames(
    removed.map(([, located]) => located),
    added.map(([, located]) => located),
  );
  const paired = new Set(pairs.values());
  const kinds = collectTypeKinds(base, revision);
  const simplify = createSimplifier(base, revision, findMovedTypes(base, revision, pairs));
  const names: NameComparison = {
    base: collectDeclaredNames(base),
    revision: collectDeclaredNames(revision),
    movedEnums: new Map(),
  };

  for (const [identity, old] of base.types) {
    // The type itself, which has another identity where a type of the same URN stands next to it at one ref only.
    const same = atRevision.get(getWrittenUrn(old));
    const current = revision.types.get(identity) ?? same ?? pairs.get(old);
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
    if (!revision.types.has(identity) && same === undefined) {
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
    changes.push(...compareType(old, current, { kinds, simplify, names }));
    if (same !== undefined && same !== current)
      changes.push(...compareType(old, same, { kinds, simplify, names }));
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
  changes.push(...compareEnumIndexes(base, revision, names.movedEnums));
  // Two contracts of the base may be the same one in the revision, which then loses a member once.
  const seen = new Set<string>();
  return changes.filter(({ id, class: found, scope, subject, message }) => {
    const key = JSON.stringify([id, found, scope, subject, message]);
    return !seen.has(key) && seen.add(key);
  });
}

/** The type and the URN its `[MessageUrn]` writes; empty without one. */
const getWrittenUrn = ({ type }: LocatedType) => (type.urn === null ? "" : `${type.fullName}\0${type.urn}`);

const collectWrittenUrns = (index: ContractIndex) =>
  new Map(
    [...index.types.values()].flatMap((located): [string, LocatedType][] =>
      located.type.urn === null ? [] : [[getWrittenUrn(located), located]],
    ),
  );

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

/** The enums of one ref by the name code writes, and such names of its other types. */
type DeclaredNames = { enums: Map<string, LocatedEnum>; types: Set<string> };

/** What the names in a property type stand for, where the types read the same at both refs. */
type NameComparison = {
  base: DeclaredNames;
  revision: DeclaredNames;
  /** The full names that a property gives an enum in the revision where they are others, by its full name at the base. */
  movedEnums: Map<string, Set<string>>;
};

const collectDeclaredNames = (index: ContractIndex): DeclaredNames => ({
  enums: new Map([...index.enums].map(([fullName, located]) => [toDottedName(fullName), located])),
  types: new Set([...index.types.values()].map(({ type }) => toDottedName(type.fullName))),
});

/** Whether a name means an enum at one ref and an object at the other, which the wire writes in another way. */
const hasOtherForm = ({ base, revision }: NameComparison, names: [string, string][]) =>
  names.some(
    ([name, next]) =>
      (base.enums.has(name) && !revision.enums.has(next) && revision.types.has(next)) ||
      (revision.enums.has(next) && !base.enums.has(name) && base.types.has(name)),
  );

function addMovedEnums({ base, revision, movedEnums }: NameComparison, names: [string, string][]): void {
  for (const [name, next] of names) {
    const [old, current] = [base.enums.get(name), revision.enums.get(next)].map(
      (located) => located?.contract.fullName,
    );
    if (old !== undefined && current !== undefined && old !== current)
      movedEnums.set(old, (movedEnums.get(old) ?? new Set()).add(current));
  }
}

/**
 * The type of the revision with the names of the base for its enums where both refs name one of the same storage: the
 * wire holds a member, not the name of its enum, so the members decide (`compareEnumIndexes`).
 */
function alignEnumNames({ base, revision }: NameComparison, type: string, other: string): string {
  const pairs = pairTypeNames(type, other);
  let at = 0;
  return replaceWholeNames(other, (written) => {
    const [name, next] = pairs[at++] ?? [written, written];
    const [old, current] = [base.enums.get(name), revision.enums.get(next)];
    return old !== undefined && old.storage === current?.storage ? name : written;
  });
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
  {
    kinds,
    simplify,
    names,
  }: { kinds: Map<string, TypeKind | null>; simplify: SimplifyType; names: NameComparison },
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
    simplify(alignTypeNames(type, ofRevision)),
  ];
  const isSameType = (type: string, ofRevision: string) => {
    const [atBase, atRevision] = toComparable(type, toBaseNames(ofRevision));
    return atBase === atRevision;
  };
  const changes: ContractChange[] = [];
  const name = current.type.fullName;
  const scope = current.source;
  const typeSites = {
    base: { path: old.path, line: old.type.line },
    revision: { path: current.path, line: current.type.line },
  };
  if (!isSameEntityName(old, current)) {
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
    const oldFull = property.fullType ?? property.type;
    const newFull = toBaseNames(next.fullType ?? next.type);
    const [oldType, newType] = toComparable(oldFull, alignEnumNames(names, oldFull, newFull));
    const isWholeOnly = stripNullable(oldType) === stripNullable(newType);
    const isSameName =
      isWholeOnly ||
      stripNullable(dropInnerAnnotations(oldType, kinds)) ===
        stripNullable(dropInnerAnnotations(newType, kinds));
    const named = isSameName ? pairTypeNames(oldFull, newFull) : [];
    addMovedEnums(names, named);
    const isOtherForm = hasOtherForm(names, named);
    if (oldType === newType && !isOtherForm) continue;
    const isNullabilityOnly = isSameName && !isOtherForm;
    // A changed annotation inside the type is one of a reference type, whatever the type around it is.
    const risk = isWholeOnly ? (getTypeKind(stripNullable(next.type), kinds) ?? "unknown") : "reference";
    changes.push({
      id: isNullabilityOnly ? "message-property-nullability-changed" : "message-property-type-changed",
      class: isNullabilityOnly ? "rollback-risk" : "breaking",
      scope,
      subject: `${name}.${next.name}`,
      message: isNullabilityOnly
        ? `${property.type} -> ${next.type}: ${NULLABILITY_RISKS[risk]}`
        : isOtherForm
          ? `${property.type} names an enum at one ref and an object at the other: messages of one build do not deserialize in the other`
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

/** Whether both publish to one exchange; `[EntityName]` may also write out the name a type has without it. */
const isSameEntityName = ({ type: old }: LocatedType, { type: current }: LocatedType) =>
  old.entityName === current.entityName ||
  (old.entityName ?? getDefaultEntityName(old)) === (current.entityName ?? getDefaultEntityName(current));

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
  if ((property.fullType ?? property.type).endsWith("?") || property.hasDefault) {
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

/** The changes of the members, under the name the enum has in the revision. */
function compareLocatedEnums(old: LocatedEnum, current: LocatedEnum): ContractChange[] {
  return compareEnums({
    enumName: current.contract.fullName,
    storage: current.storage,
    base: old.contract.declaration,
    revision: current.contract.declaration,
  }).map((change) => ({
    id: change.id,
    class: change.class,
    scope: current.source,
    subject: change.subject,
    message: `${current.storage} serialization: ${change.message.replace(/\brows?\b/g, (word) => (word === "row" ? "message" : "messages"))}`,
    ...(change.base ? { base: { path: old.path, line: change.base.line } } : {}),
    ...(change.revision ? { revision: { path: current.path, line: change.revision.line } } : {}),
  }));
}

/**
 * Enums of the sources, compared with the persisted-enums rules under the source's storage. One that a property
 * names in another way in the revision is compared with that one too: only the members travel.
 */
function compareEnumIndexes(
  base: ContractIndex,
  revision: ContractIndex,
  moved: ReadonlyMap<string, ReadonlySet<string>>,
): ContractChange[] {
  const changes: ContractChange[] = [];
  for (const [fullName, old] of base.enums) {
    const isGone = !revision.enums.has(fullName);
    const others = [...(moved.get(fullName) ?? [])];
    if (isGone) {
      changes.push({
        id: "enum-removed",
        class: "needs-action",
        scope: old.source,
        subject: fullName,
        message:
          others.length === 0
            ? "the enum is no longer declared; check that no message in flight still carries it"
            : `the enum is ${others.join(" and ")} in the revision; messages carry only its members, which are compared`,
        base: { path: old.path, line: old.contract.declaration.line },
      });
    }
    for (const name of isGone ? others : [fullName, ...others]) {
      const current = revision.enums.get(name);
      if (current !== undefined) changes.push(...compareLocatedEnums(old, current));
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
