import type { Token } from "../persisted-enums/tokenize.js";
import { findGenericEnd, isPunctuation, readTypeShape, type Scan } from "./type-shape.js";

/** Whether a value of a named type may be `null` or `undefined`. */
export type TypeValue = { isNullable: boolean; isUndefinable: boolean };

/** Global type names whose values are never `null` or `undefined`, whatever their type arguments. */
export const NON_NULLISH_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "bigint",
  "symbol",
  "object",
  "true",
  "false",
  "readonly",
  "Date",
  "Record",
  "Map",
  "Set",
  "ReadonlyMap",
  "ReadonlySet",
  "Pick",
  "Omit",
  "NonNullable",
  "Blob",
  "File",
  "FormData",
  "ArrayBuffer",
  "Uint8Array",
  "URL",
]);

/** The classes of the date libraries a client generator may write dates with, by package. */
const DATE_CLASSES: Record<string, readonly string[]> = {
  moment: ["Moment", "Duration"],
  dayjs: ["Dayjs"],
  luxon: ["DateTime", "Duration"],
  "@js-joda/core": ["LocalDate", "LocalTime", "LocalDateTime", "OffsetDateTime", "ZonedDateTime", "Duration"],
};

const NEVER_NULLISH: TypeValue = { isNullable: false, isUndefinable: false };
/** Words that go on with a type on the next line. */
const TYPE_OPERATORS = new Set(["extends", "is", "in", "keyof", "typeof", "readonly", "infer"]);

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);

type Declarations = {
  /** Every type the source declares, once per declaration. */
  declared: readonly string[];
  /** Enums and unions of literals. */
  literalTypes: ReadonlySet<string>;
  typeParameters: ReadonlySet<string>;
};

/**
 * What a value of each type name of a generated client may be, for the names every part of which is accounted for:
 * a global type, an interface, a class, an enum, and an alias of such types (`type PetId = string`,
 * `type Status = typeof Status[keyof typeof Status] | null`). A name that is missing proves nothing: it is imported,
 * a type parameter, declared more than once, `any`, or an alias of a type the reader does not read.
 */
export function readTypeValues(
  s: Scan,
  { declared, literalTypes, typeParameters }: Declarations,
): Map<string, TypeValue> {
  const imports = readImports(s);
  const bound = new Set([...declared, ...imports.names, ...typeParameters]);
  const values = new Map<string, TypeValue>();
  for (const name of [...NON_NULLISH_TYPES].filter((type) => !bound.has(type)))
    values.set(name, NEVER_NULLISH);
  const own = new Set<string>();
  const seen = new Set([...imports.names, ...typeParameters]);
  for (const name of declared) {
    if (seen.has(name)) own.delete(name);
    else own.add(name);
    seen.add(name);
  }
  for (const name of imports.dateClasses) if (!own.has(name)) values.set(name, NEVER_NULLISH);
  const aliases = readAliases(s);
  for (const name of own) if (!aliases.has(name) || literalTypes.has(name)) values.set(name, NEVER_NULLISH);
  const objects = readLiteralObjects(s);

  const visiting = new Set<string>();
  const evaluate = (name: string): TypeValue | undefined => {
    const known = values.get(name);
    const alias = aliases.get(name);
    if (known !== undefined || alias === undefined || !own.has(name) || visiting.has(name)) return known;
    visiting.add(name);
    const shape = readTypeShape(replaceObjectValues(alias, objects));
    const value = { isNullable: shape.isNullable, isUndefinable: shape.isUndefinable };
    const parts = shape.valueTypes.map(evaluate);
    visiting.delete(name);
    if (parts.includes(undefined)) return undefined;
    for (const part of parts) {
      value.isNullable ||= part?.isNullable === true;
      value.isUndefinable ||= part?.isUndefinable === true;
    }
    values.set(name, value);
    return value;
  };
  for (const name of own) evaluate(name);
  return values;
}

/** Every name the source imports, and those that stand for a class of a date library. */
function readImports({ tokens, block }: Scan): { names: Set<string>; dateClasses: Set<string> } {
  const names = new Set<string>();
  const dateClasses = new Set<string>();
  tokens.forEach((start, at) => {
    if (!isWord(start, "import") || block[at] !== -1) return;
    const bound: number[] = [];
    let index = at + 1;
    for (; index < tokens.length && tokens[index]?.kind !== "string"; index++) {
      const token = tokens[index] as Token;
      if (token.kind === "identifier") bound.push(index);
      else if (token.kind !== "punctuation" || !"{},*".includes(token.text)) return;
    }
    const classes = DATE_CLASSES[tokens[index]?.text ?? ""];
    for (const position of bound) {
      const { text } = tokens[position] as Token;
      names.add(text);
      if (classes === undefined || ["type", "from", "as"].includes(text)) continue;
      const isNamed = block[position] !== -1;
      // `import * as moment` gives `moment.Moment`; `import { DateTime }` the class itself.
      for (const known of isNamed ? classes.filter((name) => name === text) : [text, ...classes])
        dateClasses.add(known);
    }
  });
  return { names, dateClasses };
}

/** The tokens of every `type Name = ...`, by name; the last declaration of a name wins. */
function readAliases({ tokens, match }: Scan): Map<string, Token[]> {
  const aliases = new Map<string, Token[]>();
  for (let index = 0; index < tokens.length - 2; index++) {
    if (!isWord(tokens[index], "type") || !isWord(tokens[index + 1])) continue;
    let start = index + 2;
    if (isPunctuation(tokens[start], "<")) start = findGenericEnd(tokens, start) + 1;
    if (!isPunctuation(tokens[start], "=")) continue;
    start++;
    aliases.set(
      (tokens[index + 1] as Token).text,
      tokens.slice(start, findAliasEnd({ tokens, match }, start)),
    );
  }
  return aliases;
}

/** The index after the type of an alias that starts at `start`: `type Name = ...`. */
export function findAliasEnd({ tokens, match }: Pick<Scan, "tokens" | "match">, start: number): number {
  let end = start;
  for (; end < tokens.length; end++) {
    const token = tokens[end] as Token;
    if (isPunctuation(token, ";") || (end > start && isNextStatement(tokens, end))) break;
    if (token.kind === "punctuation" && "([{".includes(token.text)) end = Math.max(end, match[end] ?? end);
  }
  return end;
}

/** Whether a new statement starts at `index`: a word or a closing brace on a new line that goes on with no type. */
function isNextStatement(tokens: Token[], index: number): boolean {
  const token = tokens[index] as Token;
  const previous = tokens[index - 1] as Token;
  if (isPunctuation(token, "}")) return true;
  if (token.kind !== "identifier" || token.line === previous.line || TYPE_OPERATORS.has(token.text))
    return false;
  if (previous.kind === "identifier") return !TYPE_OPERATORS.has(previous.text);
  return previous.kind !== "punctuation" || [")", "]", "}", ">", ">>"].includes(previous.text);
}

/** The names of every `const Name = { key: "value", ... }` whose values are all literals, declared once. */
function readLiteralObjects({ tokens, match }: Scan): Set<string> {
  const names = new Set<string>();
  const seen = new Set<string>();
  tokens.forEach((token, index) => {
    const name = tokens[index + 1];
    if (token.kind !== "identifier" || !["const", "let", "var"].includes(token.text)) return;
    if (name?.kind !== "identifier") return;
    const isFirst = !seen.has(name.text);
    seen.add(name.text);
    names.delete(name.text);
    const open = index + 3;
    const close = match[open] ?? -1;
    const isObject =
      isPunctuation(tokens[index + 2], "=") &&
      isPunctuation(tokens[open], "{") &&
      close > 0 &&
      isWholeValue(tokens, close + 1);
    if (isFirst && isObject && holdsLiterals(tokens.slice(open + 1, close))) names.add(name.text);
  });
  return names;
}

/** Whether a literal that ends before `index` is the whole value of its variable, with nothing but `as const` behind it. */
function isWholeValue(tokens: Token[], index: number): boolean {
  const next = tokens[index];
  if (isWord(next, "as")) return isWord(tokens[index + 1], "const");
  return next?.kind !== "punctuation" || [";", ",", "}"].includes(next.text);
}

function holdsLiterals(body: Token[]): boolean {
  let index = 0;
  while (index < body.length) {
    if (body[index]?.kind === "punctuation" || !isPunctuation(body[index + 1], ":")) return false;
    index += 2;
    if (isPunctuation(body[index], "-")) index++;
    const value = body[index];
    const isLiteral =
      value?.kind === "string" || value?.kind === "number" || isWord(value, "true") || isWord(value, "false");
    if (!isLiteral) return false;
    index++;
    if (index < body.length && !isPunctuation(body[index], ",")) return false;
    index++;
  }
  return body.length > 0;
}

/** Writes `typeof Name[keyof typeof Name]` and `(typeof Name)[keyof typeof Name]` of a literal object as `string`. */
function replaceObjectValues(tokens: Token[], objects: ReadonlySet<string>): Token[] {
  const texts = tokens.map((token) => (token.kind === "string" ? "" : token.text));
  const result: Token[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const isGrouped = texts[index] === "(";
    const name = texts[index + (isGrouped ? 2 : 1)] ?? "";
    const form = isGrouped ? ["(", "typeof", name, ")"] : ["typeof", name];
    const expected = [...form, "[", "keyof", "typeof", name, "]"];
    if (objects.has(name) && expected.every((text, at) => texts[index + at] === text)) {
      result.push({ kind: "identifier", text: "string", line: (tokens[index] as Token).line });
      index += expected.length - 1;
    } else result.push(tokens[index] as Token);
  }
  return result;
}
