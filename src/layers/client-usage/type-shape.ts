import type { Token } from "../persisted-enums/tokenize.js";

export type Scan = {
  tokens: Token[];
  /** Index of the matching bracket for `(`, `{`, `[` and their closers; -1 for other tokens. */
  match: Int32Array;
  /** Index of the innermost `{` enclosing each token; -1 at the top level. */
  block: Int32Array;
  /** Index of the innermost `(` enclosing each token; -1 when none. */
  paren: Int32Array;
};

export const isPunctuation = (token: Token | undefined, text: string) =>
  token?.kind === "punctuation" && token.text === text;

/** How many type argument lists the token closes: `>>` is one token. */
export function countClosedAngles(token: Token | undefined): number {
  return token?.kind === "punctuation" && /^>+$/.test(token.text) ? token.text.length : 0;
}

/** The index of the `>` that closes the `<` at `open`, or the number of tokens. */
export function findGenericEnd(tokens: Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    if (isPunctuation(tokens[index], "<")) depth++;
    depth -= countClosedAngles(tokens[index]);
    if (depth <= 0) return index;
  }
  return tokens.length;
}

/** What holds the values of a named type, as oasdiff writes it into a property path. */
export type Container = "items" | "additionalProperties";

type TypeShape = {
  /** `Foo` of `Foo`, `Foo[][]` and `Record<string, Foo>`. */
  typeName?: string;
  /** The arrays and maps around `typeName`, outermost first; missing when there is none. */
  containers?: Container[];
  isNullable: boolean;
  isUndefinable: boolean;
  /** See `TypeMember.valueTypes`. */
  valueTypes: string[];
};

const ARRAY_TYPES = new Set(["Array", "ReadonlyArray"]);
/** Utility types that change the members of their argument only: the value is `null` when the argument may be. */
const MEMBER_MAPPING_TYPES = new Set(["Partial", "Required", "Readonly"]);

/** Stands for a type the reader does not read: no type has this name, so it proves nothing. */
export const UNREAD_TYPE = "?";

/** The parts of a type at a top-level `|` or `&`; brackets and type arguments keep their own. */
export function splitType(tokens: Token[], separator: "|" | "&"): Token[][] {
  const parts: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === "punctuation") {
      if ("([{<".includes(token.text)) depth++;
      else if (")]}".includes(token.text) || countClosedAngles(token) > 0) {
        depth = Math.max(0, depth - token.text.length);
      } else if (token.text === separator && depth === 0) {
        parts.push([]);
        continue;
      }
    }
    parts.at(-1)?.push(token);
  }
  return parts.filter((part) => part.length > 0);
}

/** Whether the bracket (or `<`) that opens the tokens is closed by their last token. */
function isOneGroup(tokens: Token[]): boolean {
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "punctuation") continue;
    if ("([{<".includes(token.text)) depth++;
    else if (")]}".includes(token.text) || countClosedAngles(token) > 0) depth -= token.text.length;
    if (depth <= 0) return depth === 0 && index === tokens.length - 1;
  }
  return false;
}

/** What the value of a type may be; see `TypeShape`. */
type ValueShape = Pick<TypeShape, "isNullable" | "isUndefinable" | "valueTypes">;

const toValueShape = (valueTypes: string[]): ValueShape => ({
  isNullable: false,
  isUndefinable: false,
  valueTypes,
});

/** What a value may be that is one of the parts, or all of them at once. */
function joinValueShapes(parts: ValueShape[]): ValueShape {
  return {
    isNullable: parts.some((part) => part.isNullable),
    isUndefinable: parts.some((part) => part.isUndefinable),
    valueTypes: [...new Set(parts.flatMap((part) => part.valueTypes))],
  };
}

function readUnion(tokens: Token[]): ValueShape {
  const alternatives = splitType(tokens, "|");
  return alternatives.length === 0
    ? toValueShape([UNREAD_TYPE])
    : joinValueShapes(alternatives.map(readAlternative));
}

/**
 * What one alternative's value may be. No name for `Foo[]`, `Array<Foo>`, `{ ... }`, a tuple and a literal, whatever
 * they hold. Only these forms, parentheses around them and a plain name with type arguments are read. An indexed
 * access (`Dto["days"]`), a conditional or mapped type, `typeof`, `keyof`, a function type and anything else is
 * `UNREAD_TYPE`.
 */
function readAlternative(alternative: Token[]): ValueShape {
  const parts = splitType(alternative, "&");
  if (parts.length > 1) return joinValueShapes(parts.map(readAlternative));
  const tokens = alternative[0]?.text === "readonly" ? alternative.slice(1) : alternative;
  const [first] = tokens;
  const last = tokens.at(-1);
  if (first === undefined) return toValueShape([UNREAD_TYPE]);
  if (tokens.length === 1 && first.kind === "identifier" && ["null", "undefined"].includes(first.text)) {
    return {
      ...toValueShape([]),
      isNullable: first.text === "null",
      isUndefinable: first.text === "undefined",
    };
  }
  if (tokens.length === 1 && (first.kind === "string" || first.kind === "number")) return toValueShape([]);
  if (tokens.length === 2 && isPunctuation(first, "-") && last?.kind === "number") return toValueShape([]);
  if (isPunctuation(first, "(") && isOneGroup(tokens)) return readUnion(tokens.slice(1, -1));
  if (isPunctuation(last, "]") && isPunctuation(tokens.at(-2), "[")) {
    const element = tokens.slice(0, -2);
    // `keyof T[]` or `A extends B ? C : D[]` only end like an array.
    const isElement = isOneGroup(element) || !readAlternative(element).valueTypes.includes(UNREAD_TYPE);
    return toValueShape(isElement ? [] : [UNREAD_TYPE]);
  }
  if ((isPunctuation(first, "{") || isPunctuation(first, "[")) && isOneGroup(tokens)) return toValueShape([]);
  const names: string[] = [];
  let index = 0;
  while (tokens[index]?.kind === "identifier") {
    names.push((tokens[index] as Token).text);
    index++;
    if (!isPunctuation(tokens[index], ".")) break;
    index++;
  }
  const rest = tokens.slice(index);
  const isName = names.length > 0 && !isPunctuation(tokens[index - 1], ".");
  if (!isName || (rest.length > 0 && !(isPunctuation(rest[0], "<") && isOneGroup(rest)))) {
    return toValueShape([UNREAD_TYPE]);
  }
  if (names.length === 1 && ARRAY_TYPES.has(first.text)) return toValueShape([]);
  if (names.length === 1 && MEMBER_MAPPING_TYPES.has(first.text)) return readUnion(rest.slice(1, -1));
  return toValueShape(names);
}

/** `Foo` and the arrays and maps around it; `undefined` for a type of any other form. */
function readNamedType(tokens: Token[]): { typeName: string; containers: Container[] } | undefined {
  const [first, second] = tokens;
  const wrap = (container: Container, inner: Token[]) => {
    const read = readNamedType(inner);
    return read && { ...read, containers: [container, ...read.containers] };
  };
  if (first === undefined) return undefined;
  if (tokens.length === 1) {
    return first.kind === "identifier" ? { typeName: first.text, containers: [] } : undefined;
  }
  if (isPunctuation(first, "(") && isOneGroup(tokens)) return readNamedType(tokens.slice(1, -1));
  if (isPunctuation(tokens.at(-1), "]") && isPunctuation(tokens.at(-2), "[")) {
    return wrap("items", tokens.slice(first.text === "readonly" ? 1 : 0, -2));
  }
  if (first.kind === "identifier" && isPunctuation(second, "<") && isOneGroup(tokens.slice(1))) {
    const argument = tokens.slice(2, -1);
    if (ARRAY_TYPES.has(first.text)) return wrap("items", argument);
    const isMap =
      first.text === "Record" && argument[0]?.text === "string" && isPunctuation(argument[1], ",");
    return isMap ? wrap("additionalProperties", argument.slice(2)) : undefined;
  }
  // `{ [key: string]: Foo }`, with nothing else in the braces.
  const isIndexed =
    isPunctuation(first, "{") &&
    isPunctuation(second, "[") &&
    isPunctuation(tokens[3], ":") &&
    tokens[4]?.text === "string" &&
    isPunctuation(tokens[5], "]") &&
    isPunctuation(tokens[6], ":") &&
    isOneGroup(tokens);
  if (!isIndexed) return undefined;
  const isEnded = [";", ","].some((end) => isPunctuation(tokens.at(-2), end));
  return wrap("additionalProperties", tokens.slice(7, isEnded ? -2 : -1));
}

/** Reads `Foo`, an array or a map of it, each with `| null | undefined`; anything else has no type name. */
export function readTypeShape(tokens: Token[]): TypeShape {
  const shape: TypeShape = readUnion(tokens);
  const named = splitType(tokens, "|").filter(
    (alternative) =>
      !(alternative.length === 1 && ["null", "undefined"].includes(alternative[0]?.text ?? "")),
  );
  const read = named.length === 1 ? readNamedType(named[0] as Token[]) : undefined;
  if (read === undefined) return shape;
  shape.typeName = read.typeName;
  if (read.containers.length > 0) shape.containers = read.containers;
  return shape;
}
