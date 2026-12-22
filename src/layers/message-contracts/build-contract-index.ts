import type { EnumStorage } from "../persisted-enums/compare-enums.js";
import { CSHARP_NAME, CSHARP_NAME_PART } from "../persisted-enums/tokenize.js";
import type { ContractEnum, ContractProperty, ContractType } from "./parse-contracts.js";
import {
  createTypeResolver,
  type Meaning,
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
  /** The declarations of a partial type: a name in one means what the `using` directives of its file say. */
  parts?: ContractType[];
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
  /** By identity: the message URN without its `urn:message:`, which `[MessageUrn]` or the full name gives. */
  types: Map<string, LocatedType>;
  enums: Map<string, LocatedEnum>;
  /** Types that cannot be compared, for example a full name declared twice without `partial`. */
  failures: string[];
  /** Type names that may mean several types of the sources. */
  notes: string[];
};

/** `Acme.Orders:Outer+Placed` for `Acme.Orders.Outer+Placed`, as MassTransit writes the URN of a type. */
export const getDefaultIdentity = ({ namespace, fullName }: ContractType) =>
  namespace === "" ? fullName : `${namespace}:${fullName.slice(namespace.length + 1)}`;

/** The exchange RabbitMQ gets for a type without `[EntityName]`; `null` for a generic type, whose arguments it holds. */
export const getDefaultEntityName = (type: ContractType) =>
  type.fullName.includes("`") ? null : getDefaultIdentity(type).replaceAll("+", "-");

export const getWireKey = (property: ContractProperty) => property.wireName.toLowerCase();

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
      parts: declarations.map((located) => located.type),
      type: {
        ...first.type,
        urn: declarations.find((located) => located.type.urn !== null)?.type.urn ?? null,
        entityName: declarations.find((located) => located.type.entityName !== null)?.type.entityName ?? null,
        baseTypes: [...new Set(declarations.flatMap((located) => located.type.baseTypes))],
        properties: [...properties.values()],
        offWire: {
          names: ignored,
          explicit: declarations.flatMap((located) => located.type.offWire.explicit),
          computed: declarations.flatMap((located) => located.type.offWire.computed),
          parameters: declarations.flatMap((located) => located.type.offWire.parameters),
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
      if (meaning === undefined || "ambiguous" in meaning) return written.name;
      return "written" in meaning ? meaning.written : toDottedName(meaning.fullName);
    });
  /** What a base type means, and the text with its type arguments: that of the alias when it is one of a generic type. */
  const resolveBase = (baseType: string, type: ContractType): { baseType: string; meaning: Meaning } => {
    const [head] = baseType.split("<") as [string];
    const arity = baseType === head ? 0 : splitTypeArguments(baseType.slice(head.length)).length;
    const meaning = resolveName({ name: head.replace(/\?$/, ""), arity }, type);
    if (meaning === undefined || !("written" in meaning) || arity > 0) return { baseType, meaning };
    const target = meaning.written;
    const name = target.split("<")[0] as string;
    if (name === target) return { baseType, meaning };
    const targetArity = splitTypeArguments(target.slice(name.length)).length;
    // The names of the target are written in full, and no `using` reaches them.
    const scope = { fullName: "", namespace: "", usings: [] };
    return { baseType: target, meaning: resolveName({ name, arity: targetArity }, scope) };
  };

  const flattened = new Map<string, Flattened>();
  /** How often a type was left out because it is being read: what was read without it is not the whole type. */
  let cuts = 0;
  const flatten = (located: LocatedType, visiting: Set<string>): Flattened => {
    const known = flattened.get(located.type.fullName);
    if (known !== undefined) return known;
    const cutsBefore = cuts;
    visiting.add(located.type.fullName);
    const { type: own, parts = [own] } = located;
    const findPart = (isIn: (part: ContractType) => boolean) => parts.find(isIn) ?? own;
    const properties = new Map(
      own.properties.map((property) => {
        const part = findPart((candidate) => candidate.properties.includes(property));
        return [getWireKey(property), { ...property, fullType: writeInFull(property.type, part) }];
      }),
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
    const computed = new Map(
      own.offWire.computed.map(({ name, type }) => {
        const part = findPart(({ offWire }) => offWire.computed.some((member) => member.name === name));
        return [name, writeInFull(type, part)];
      }),
    );
    // What the derived type does with a member decides its place on the wire, also under another wire name.
    const isHidden = ({ name, type, fullType = type }: ContractProperty, isInterface: boolean) =>
      hidden.all.has(name) ||
      // Next to `string IKeyed.Id`, the public `Guid Id => ...` still stands for the `Guid Id` of another interface.
      (isInterface && hidden.ofInterfaces.has(name) && computed.get(name) !== fullType);
    /**
     * `record Placed(Guid Id) : Event(Id)` where `Event` has an `Id`: C# gives the parameter no member of its own, so
     * the attributes of `Event` say where `Id` is on the wire.
     */
    const passOn = (above: Flattened) => {
      const parameters = [...properties.values()].filter(({ isParameter }) => isParameter);
      const names = new Set([...parameters.map(({ name }) => name), ...own.offWire.parameters]);
      const members = new Map(above.type.properties.map((property) => [property.name, property]));
      for (const name of names) {
        const member = members.get(name);
        if (member?.isAbstract || (member === undefined && !above.hidden.all.has(name))) continue;
        const parameter = parameters.find((candidate) => candidate.name === name);
        if (member === undefined) {
          if (parameter !== undefined) properties.delete(getWireKey(parameter));
        } else if (parameter === undefined) hidden.all.delete(name);
        else if (getWireKey(parameter) !== getWireKey(member)) {
          properties.delete(getWireKey(parameter));
          properties.set(getWireKey(member), { ...parameter, wireName: member.wireName });
        }
      }
    };
    const inherit = (base: LocatedType, baseType: string, fullBase: string) => {
      const isInterface = base.type.kind === "interface";
      const fill = createTypeFiller(base.type.typeParameters, baseType);
      const fillInFull = createTypeFiller(base.type.typeParameters, fullBase);
      const flat = flatten(base, visiting);
      const { type, bases, hidden: above, unsure: unsureAbove } = flat;
      if (!isInterface) passOn(flat);
      for (const name of bases.all) all.add(fillInFull(name));
      for (const name of bases.declared) declared.add(name);
      for (const [key, meanings] of unsureAbove) addUnsure(key, meanings);
      for (const inherited of type.properties) {
        const { fullType = inherited.type } = inherited;
        const property = { ...inherited, type: fill(inherited.type), fullType: fillInFull(fullType) };
        if (!isHidden(property, isInterface) && !properties.has(getWireKey(property)))
          properties.set(getWireKey(property), property);
      }
      if (isInterface) return;
      // A base class implements the interfaces next to it in the list.
      for (const name of above.all) hidden.all.add(name);
      for (const name of above.ofInterfaces) hidden.ofInterfaces.add(name);
    };
    const interfaces: [LocatedType, string, string][] = [];
    const doubtful: LocatedType[] = [];
    for (const writtenBase of located.type.baseTypes) {
      const part = findPart(({ baseTypes }) => baseTypes.includes(writtenBase));
      const fullBase = writeInFull(writtenBase, part);
      direct.push(fullBase);
      all.add(fullBase);
      const { baseType, meaning } = resolveBase(writtenBase, part);
      if (meaning === undefined || "written" in meaning) continue;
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
  const defaults = new Set(
    [...merged.values()].filter(({ type }) => type.urn === null).map(({ type }) => getDefaultIdentity(type)),
  );
  for (const located of merged.values()) {
    const { type, bases, unsure } = flatten(located, new Set());
    let identity = type.urn ?? getDefaultIdentity(type);
    // A contract on its way to another namespace may stand next to the old one, whose URN it takes.
    if (type.urn !== null && defaults.has(identity)) identity += ` (${type.fullName})`;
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

/** Writes the type arguments of a base type into the types of its properties: `T` as `Order` for `Envelope<Order>`. */
function createTypeFiller(parameters: readonly string[], baseType: string): (type: string) => string {
  const start = baseType.indexOf("<");
  if (parameters.length === 0 || start === -1) return (type) => type;
  return createNameFiller(parameters, splitTypeArguments(baseType.slice(start)));
}

/** Writes each argument for the name of its parameter; all at once, so an argument named like a parameter stays. */
export function createNameFiller(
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
