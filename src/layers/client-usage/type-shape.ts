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

type TypeShape = {
  typeName?: string;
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
function splitType(tokens: Token[], separator: "|" | "&"): Token[][] {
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

/** Reads `Foo`, `Foo[]`, `Array<Foo>`, `Foo | null | undefined`; anything else has no type name. */
export function readTypeShape(tokens: Token[]): TypeShape {
  const shape: TypeShape = readUnion(tokens);
  const named = splitType(tokens, "|").filter(
    (alternative) =>
      !(alternative.length === 1 && ["null", "undefined"].includes(alternative[0]?.text ?? "")),
  );
  if (named.length !== 1) return shape;
  const texts = (named[0] as Token[]).map((token) => token.text);
  const [first] = texts;
  if (first === undefined || (named[0] as Token[])[0]?.kind !== "identifier") return shape;
  if (texts.length === 1) return { ...shape, typeName: first };
  if (texts.length === 3 && texts[1] === "[" && texts[2] === "]") return { ...shape, typeName: first };
  if (texts.length === 4 && first === "Array" && texts[1] === "<" && texts[3] === ">") {
    return { ...shape, typeName: texts[2] as string };
  }
  return shape;
}
