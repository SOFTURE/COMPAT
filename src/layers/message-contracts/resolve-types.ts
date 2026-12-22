import { CSHARP_NAME, CSHARP_NAME_PART } from "../persisted-enums/tokenize.js";

/** A `using` of a file: `using Acme.Common;`, or `using Event = Acme.Common.IEvent;` with an alias. */
export type Using = {
  /** The namespace whose body holds the directive; empty at the top of the file and for a `global using`. */
  scope: string;
  target: string;
  alias?: string;
};

/** The place a type name is written at: inside a type, below the `using` directives that reach it. */
export type TypeScope = { fullName: string; namespace: string; usings: readonly Using[] };

/** The declared type a name means; `ambiguous` when several may be meant; `undefined` for one declared elsewhere. */
export type Meaning = { fullName: string } | { ambiguous: string[] } | undefined;

type WrittenName = { name: string; arity: number };

export type TypeResolver = (written: WrittenName, scope: TypeScope) => Meaning;

/** `Acme.Outer.Inner` for `Acme.Outer`1+Inner`: the name as C# code writes it. */
export const toDottedName = (fullName: string) => fullName.replace(/`\d+/g, "").replaceAll("+", ".");

const getArity = (fullName: string) => Number(/`(\d+)$/.exec(fullName)?.[1] ?? 0);

const getParent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf(".")));

/** `Acme.Orders`, `Acme` and the empty global namespace for `Acme.Orders`. */
function* walkOutwards(path: string): Generator<string> {
  let current = path;
  while (current !== "") {
    yield current;
    current = getParent(current);
  }
  yield "";
}

const joinName = (path: string, name: string) => (path === "" ? name : `${path}.${name}`);

/**
 * Finds the types that names mean as the compiler does: from the scope outwards through the enclosing types and
 * namespaces, at each namespace first its own types, then those of its `using` directives. A name that this does not
 * find may still come in by a `using` nobody read (of the project file, of a file outside the sources), so then every
 * declared type of that name counts.
 */
export function createTypeResolver(fullNames: Iterable<string>): TypeResolver {
  const byPath = new Map<string, string>();
  const bySimpleName = new Map<string, string[]>();
  const getKey = (path: string, arity: number) => `${path}\`${arity}`;
  for (const fullName of fullNames) {
    const path = toDottedName(fullName);
    const arity = getArity(fullName);
    byPath.set(getKey(path, arity), fullName);
    const simple = getKey(path.slice(path.lastIndexOf(".") + 1), arity);
    bySimpleName.set(simple, [...(bySimpleName.get(simple) ?? []), fullName]);
  }

  const findFrom = (scope: string, name: string, arity: number): string | undefined => {
    for (const path of walkOutwards(scope)) {
      const found = byPath.get(getKey(joinName(path, name), arity));
      if (found !== undefined) return found;
    }
    return undefined;
  };

  return ({ name, arity }, { fullName, namespace, usings }) => {
    const simple = name.slice(name.lastIndexOf(".") + 1);
    const candidates = bySimpleName.get(getKey(simple, arity)) ?? [];
    if (candidates.length === 0) return undefined;
    const [head, ...rest] = name.split(".") as [string, ...string[]];
    for (const path of walkOutwards(toDottedName(fullName))) {
      const own = byPath.get(getKey(joinName(path, name), arity));
      if (own !== undefined) return { fullName: own };
      const isNamespace = path === "" || path === namespace || namespace.startsWith(`${path}.`);
      const visible = isNamespace ? usings.filter(({ scope }) => scope === path) : [];
      const alias = visible.find((directive) => directive.alias === head);
      if (alias !== undefined) {
        const found = findFrom(alias.scope, [alias.target, ...rest].join("."), arity);
        return found === undefined ? undefined : { fullName: found };
      }
      const imported = new Set(
        visible.flatMap((directive) =>
          directive.alias === undefined
            ? (findFrom(directive.scope, `${directive.target}.${name}`, arity) ?? [])
            : [],
        ),
      );
      if (imported.size > 1) return { ambiguous: [...imported].sort() };
      const [only] = imported;
      if (only !== undefined) return { fullName: only };
    }
    const named = candidates.filter((candidate) => `.${toDottedName(candidate)}`.endsWith(`.${name}`));
    const [first, ...others] = named;
    if (first === undefined) return undefined;
    return others.length === 0 ? { fullName: first } : { ambiguous: named.sort() };
  };
}

/** `Order` and `Dictionary<string, int>` of `<Order, Dictionary<string, int>>`. */
export function splitTypeArguments(list: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of list) {
    if (/[>)\]]/.test(char)) depth--;
    if (depth === 0 && parts.at(-1) !== "") break;
    if (char === "," && depth === 1) parts.push("");
    else if (depth > 0) parts[parts.length - 1] += char;
    if (/[<([]/.test(char)) depth++;
  }
  return parts.map((part) => part.trim());
}

/** A name with the names in front of it: `Acme.Orders.Address`. */
const WHOLE_NAME = new RegExp(`[${CSHARP_NAME_PART}.]+`, "g");
const NAME_START = new RegExp(`^${CSHARP_NAME}`);

/** Writes every type name inside a normalized type with what `replace` gives; the names of tuple elements stay. */
export function replaceTypeNames(type: string, replace: (written: WrittenName) => string): string {
  return type.replace(WHOLE_NAME, (name, offset: number) => {
    // `(string? City, int Zip)`: only the name of an element follows a blank that no comma stands before.
    const isElement = type[offset - 1] === " " && type[offset - 2] !== ",";
    if (isElement || !NAME_START.test(name)) return name;
    const end = offset + name.length;
    return replace({ name, arity: type[end] === "<" ? splitTypeArguments(type.slice(end)).length : 0 });
  });
}

/**
 * Writes the names of `other` as `type` does where one of the two only leaves out the namespace: a name the reader
 * found and one it could not find are then no difference (`Acme.Address` and `Address`).
 */
export function alignTypeNames(type: string, other: string): string {
  const names = type.match(WHOLE_NAME) ?? [];
  if (names.length !== (other.match(WHOLE_NAME) ?? []).length) return other;
  let at = 0;
  return other.replace(WHOLE_NAME, (written) => {
    const name = names[at++] as string;
    return name.endsWith(`.${written}`) || written.endsWith(`.${name}`) ? name : written;
  });
}
