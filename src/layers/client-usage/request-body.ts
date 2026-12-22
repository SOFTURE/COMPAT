import type { Token } from "../persisted-enums/tokenize.js";
import {
  type Declaration,
  findBodyEnd,
  findBoundName,
  findExpressionEnd,
  findInitializer,
  findListEnd,
  OPENERS,
  readCalleeName,
  readParameters,
} from "./declarations.js";
import { findPossibleChange, findWrite } from "./name-uses.js";
import { type Container, isPunctuation, readTypeShape, type Scan } from "./type-shape.js";

/** The parameter of a client function that a request sends, whole and unchanged, as its body. */
export type RequestBody = {
  typeName: string;
  /** The arrays and maps around `typeName`, outermost first; missing when there is none. */
  containers?: Container[];
  isOptional: boolean;
  /** Position of the parameter. */
  index: number;
  /**
   * The parameter stands under a key of the second argument of `post` (`http.post(url, { data: pet })`): the body for
   * one library, a member of the body for another. It proves nothing about what is sent.
   */
  mayBeWrapped?: true;
};

/** Tokens `[start, end)`. */
type Range = { start: number; end: number };
/** The expression a request sends; `undefined` for a body that is there but stands in no form the reader knows. */
type SentValue = { value: Range; mayBeWrapped: boolean } | undefined;

const BODY_KEYS = new Set(["body", "data", "json"]);
const URL_KEYS = new Set(["url", "uri", "path", "endpoint"]);
/** Calls named by a method whose second argument is the body. */
const SENDS_ARGUMENT = new Set(["post", "put", "patch"]);
const TAKES_OPTIONS = new Set(["get", "head", "delete", "options", "trace"]);
/** Functions that take the options of a request besides its URL: `fetch`, `customInstance`, `this.http.request`. */
const REQUEST_FUNCTION = /fetch|request|axios|http|instance|client/i;
/** Calls around a URL that give a URL back. */
const URL_WRAPPERS = new Set(["URL", "String", "encodeURI"]);
/** Libraries whose `post(url, { json: pet })` sends the value of `json`. */
const JSON_OPTION_LIBRARIES = new Set(["ky", "got"]);
const DECLARES_VARIABLE = new Set(["const", "let", "var"]);
const CONTROL_WORDS = new Set(["if", "for", "while", "switch", "with"]);
/** What stands before the `{` of an object literal; before the `{` of a block stands something else. */
const BEFORE_OBJECT = new Set(["(", ",", "[", "=", ":", "?", "|", "&"]);
/** How many variables may stand between the parameter and the request (`const content_ = JSON.stringify(body)`). */
const MAX_VARIABLES = 4;

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);

/**
 * The parameter of the function that the request to the URL at `url` sends as its body. The body has to be read to
 * its end as that parameter, alone or in `JSON.stringify(...)`: `data.requestBody`, `{ ...pet }` or `toJson(pet)`
 * is something else. `undefined` when it is anything else, when there are several, or when the parameter may change.
 */
export function readRequestBody(s: Scan, url: number, declaration: Declaration): RequestBody | undefined {
  const reader = { s, declaration, seen: new Set<string>() };
  const found = findSentValues(reader, url);
  const parameters = readParameters(s, declaration.paramsOpen, declaration.paramsClose);
  const sent = found.map((item) => {
    const use = item && resolveParameter(reader, item.value, new Set(parameters.map(({ name }) => name)));
    return use === undefined ? undefined : { use, mayBeWrapped: item?.mayBeWrapped === true };
  });
  const [first] = sent;
  if (first === undefined) return undefined;
  const name = (s.tokens[first.use] as Token).text;
  if (sent.some((item) => item === undefined || (s.tokens[item.use] as Token).text !== name))
    return undefined;
  if (mayChange(reader, first.use)) return undefined;
  const index = parameters.findIndex((parameter) => parameter.name === name);
  const parameter = parameters[index];
  const shape = readTypeShape(parameter?.typeTokens ?? []);
  if (parameter === undefined || shape.typeName === undefined) return undefined;
  return {
    typeName: shape.typeName,
    ...(shape.containers === undefined ? {} : { containers: shape.containers }),
    isOptional: parameter.isOptional || shape.isUndefinable || shape.isNullable,
    index,
    ...(sent.some((item) => item?.mayBeWrapped) ? { mayBeWrapped: true as const } : {}),
  };
}

type Reader = { s: Scan; declaration: Declaration; seen: Set<string> };

/** The innermost bracket of the function's body that is open at `index`; -1 when none is. */
function findOpener({ s, declaration }: Reader, index: number): number {
  for (let cursor = index - 1; cursor > declaration.paramsClose; cursor--) {
    const other = s.match[cursor] ?? -1;
    if (other >= 0 && other < cursor) cursor = other;
    else if (other > cursor) return cursor;
  }
  return -1;
}

/** The items between the bracket at `open` and its pair, split at commas. */
function readItems(s: Scan, open: number): Range[] {
  const close = s.match[open] ?? open;
  const items: Range[] = [];
  for (let start = open + 1; start < close; ) {
    const end = findListEnd(s, start, close);
    items.push({ start, end });
    start = end + 1;
  }
  return items;
}

/** Every body sent by a request that takes the URL at `anchor`, directly or through a variable. */
function findSentValues(reader: Reader, anchor: number): SentValue[] {
  const { s } = reader;
  const open = findOpener(reader, anchor);
  const opener = s.tokens[open]?.text;
  if (opener === "[") return [];
  if (opener === "(") return findSentByCall(reader, { open, anchor });
  if (opener === "{" && isObjectLiteral(s, open)) {
    const key = s.tokens[findItem(s, open, anchor)?.start ?? -1];
    return key !== undefined && URL_KEYS.has(key.text.toLowerCase()) ? readObjectBody(s, open) : [];
  }
  const name = findAssignedVariable(reader, anchor);
  return name === undefined ? [] : findSentThroughVariable(reader, name);
}

function isObjectLiteral(s: Scan, open: number): boolean {
  const before = s.tokens[open - 1];
  return before?.kind === "punctuation" ? BEFORE_OBJECT.has(before.text) : isWord(before, "return");
}

function findItem(s: Scan, open: number, index: number): Range | undefined {
  return readItems(s, open).find(({ start, end }) => index >= start && index < end);
}

function findSentByCall(reader: Reader, { open, anchor }: { open: number; anchor: number }): SentValue[] {
  const { s } = reader;
  const callee = readCalleeName(s, open);
  const before = s.tokens[open - 1];
  if (callee === undefined || (before?.kind === "identifier" && ["return", "await"].includes(before.text))) {
    // A group around the URL; a call of anything but a name is no request the reader knows.
    const isCall = before?.kind === "punctuation" && [")", "]", ">"].includes(before.text);
    return isCall ? [] : findSentValues(reader, open);
  }
  if (URL_WRAPPERS.has(callee)) return findSentValues(reader, open);
  const items = readItems(s, open);
  const position = items.findIndex(({ start, end }) => anchor >= start && anchor < end);
  const rest = items.slice(position + 1);
  const method = callee.toLowerCase();
  if (SENDS_ARGUMENT.has(method)) return position === 0 && rest[0] ? [readArgument(reader, rest[0])] : [];
  const objects = rest.map((item) => findObject(reader, item));
  const isRequest = TAKES_OPTIONS.has(method) || REQUEST_FUNCTION.test(callee);
  const values = objects.flatMap((object) => {
    if (object === undefined || !(isRequest || hasKey(s, object, "method"))) return [];
    return readObjectBody(s, object);
  });
  const [next] = rest;
  // `request("post", "/x", body)`: only the name of the argument tells what it is.
  const isNamedBody =
    next !== undefined && next.end === next.start + 1 && BODY_KEYS.has(textAt(s, next.start));
  if (values.length === 0 && isRequest && isNamedBody) return [{ value: next, mayBeWrapped: false }];
  return values;
}

const textAt = (s: Scan, index: number) => s.tokens[index]?.text ?? "";

/** The second argument of `post(url, ...)`: the body, or an object that may hold it. */
function readArgument(reader: Reader, item: Range): SentValue {
  const { s } = reader;
  const object = findObject(reader, item);
  if (object === undefined) return { value: item, mayBeWrapped: false };
  const [sent, ...more] = readObjectBody(s, object);
  if (sent === undefined || more.length > 0) return undefined;
  const isJson = hasKey(s, object, "json") && usesJsonOption(s);
  return { value: sent.value, mayBeWrapped: !isJson };
}

function usesJsonOption(s: Scan): boolean {
  return s.tokens.some(
    (token, index) =>
      token.kind === "string" && JSON_OPTION_LIBRARIES.has(token.text) && isWord(s.tokens[index - 1], "from"),
  );
}

const hasKey = (s: Scan, open: number, key: string) =>
  readItems(s, open).some(({ start }) => textAt(s, start) === key);

/** The value of `body`, `data` or `json` in an object literal. */
function readObjectBody(s: Scan, open: number): SentValue[] {
  return readItems(s, open)
    .filter(({ start }) => s.tokens[start]?.kind !== "punctuation" && BODY_KEYS.has(textAt(s, start)))
    .map(({ start, end }) => {
      if (end === start + 1) return { value: { start, end }, mayBeWrapped: false };
      const isValue = isPunctuation(s.tokens[start + 1], ":");
      return isValue ? { value: { start: start + 2, end }, mayBeWrapped: false } : undefined;
    });
}

/** The `{` of the object literal an argument is, itself or as the variable that holds it. */
function findObject(reader: Reader, { start, end }: Range): number | undefined {
  const { s } = reader;
  if (isPunctuation(s.tokens[start], "{")) return s.match[start] === end - 1 ? start : undefined;
  if (end !== start + 1 || !isWord(s.tokens[start])) return undefined;
  const value = findVariable(reader, start, BODY_KEYS);
  return value && isPunctuation(s.tokens[value.start], "{") && s.match[value.start] === value.end - 1
    ? value.start
    : undefined;
}

/**
 * The value of the variable at `use`, declared once in the function and not written to; a write to a member counts
 * when it is one of `members`, or any without them.
 */
function findVariable(
  { s, declaration }: Reader,
  use: number,
  members?: ReadonlySet<string>,
): Range | undefined {
  const name = textAt(s, use);
  const range = { start: declaration.paramsClose, end: declaration.end };
  const declared: number[] = [];
  for (let index = range.start; index < range.end; index++) {
    if (isWord(s.tokens[index], name) && DECLARES_VARIABLE.has(textAt(s, index - 1))) declared.push(index);
  }
  const [index, second] = declared;
  if (index === undefined || second !== undefined) return undefined;
  if (findWrite(s, { ...range, name, members }) !== undefined || isWrittenInHole(s, range, name))
    return undefined;
  const equals = findInitializer(s, index + 1);
  return equals < 0 ? undefined : { start: equals + 1, end: findExpressionEnd(s, equals + 1) };
}

/** Whether a template hole between the tokens may write to the name. */
function isWrittenInHole(s: Scan, { start, end }: Range, name: string): boolean {
  return s.tokens
    .slice(start, end)
    .some((token) =>
      token.holes?.some(
        (hole) => hole.includes(name) && /(?<![=!<>])=(?![=>])|\+\+|--|\bdelete\b/.test(hole),
      ),
    );
}

/** The variable that gets the expression at `index`: `url` of `let url = base + "/pets"`. */
function findAssignedVariable({ s, declaration }: Reader, index: number): string | undefined {
  for (let cursor = index - 1; cursor > declaration.paramsClose; cursor--) {
    const other = s.match[cursor] ?? -1;
    if (other >= 0 && other < cursor) {
      cursor = other;
      continue;
    }
    if ([";", ",", "=>"].includes(textAt(s, cursor)) || OPENERS[textAt(s, cursor)] !== undefined)
      return undefined;
    if (isWord(s.tokens[cursor], "return")) return undefined;
    if (!isPunctuation(s.tokens[cursor], "=")) continue;
    const isAppended = isPunctuation(s.tokens[cursor - 1], "+");
    const name = isAppended ? cursor - 2 : findBoundName(s, cursor);
    return name !== undefined && isWord(s.tokens[name]) ? textAt(s, name) : undefined;
  }
  return undefined;
}

/** What the requests that take the URL in the variable `name` send. */
function findSentThroughVariable(reader: Reader, name: string): SentValue[] {
  const { s, declaration, seen } = reader;
  if (seen.has(name)) return [];
  seen.add(name);
  const values: SentValue[] = [];
  for (let index = declaration.paramsClose; index < declaration.end; index++) {
    const token = s.tokens[index] as Token;
    const isMember = [".", "?."].includes(textAt(s, index - 1));
    const isUse = isWord(token, name)
      ? !isMember && !DECLARES_VARIABLE.has(textAt(s, index - 1))
      : token.holes?.some((hole) =>
          new RegExp(`(?<![\\w$.])${name.replaceAll("$", "\\$")}(?![\\w$])`).test(hole),
        );
    if (isUse) values.push(...findSentValues(reader, index));
  }
  return values;
}

/** The index where the expression names the parameter it is: `pet`, `JSON.stringify(pet)`, or a variable of these. */
function resolveParameter(
  reader: Reader,
  value: Range,
  parameters: ReadonlySet<string>,
  depth = 0,
): number | undefined {
  const { s } = reader;
  let { start, end } = value;
  const isStringified =
    isWord(s.tokens[start], "JSON") &&
    isPunctuation(s.tokens[start + 1], ".") &&
    isWord(s.tokens[start + 2], "stringify") &&
    isPunctuation(s.tokens[start + 3], "(") &&
    s.match[start + 3] === end - 1;
  if (isStringified) {
    start += 4;
    end -= isPunctuation(s.tokens[end - 2], ",") ? 2 : 1;
  }
  if (end !== start + 1 || !isWord(s.tokens[start])) return undefined;
  const name = textAt(s, start);
  if (isBoundInside(reader, start)) return undefined;
  const initial = findVariable(reader, start);
  if (initial !== undefined && !parameters.has(name) && depth < MAX_VARIABLES) {
    return resolveParameter(reader, initial, parameters, depth + 1);
  }
  return parameters.has(name) && !isDeclaredInside(reader, name) ? start : undefined;
}

/** Whether a function inside the one that is read binds the name at `index` as a parameter. */
function isBoundInside({ s, declaration }: Reader, index: number): boolean {
  const name = textAt(s, index);
  for (let cursor = index - 1; cursor > declaration.paramsClose; cursor--) {
    if (isWord(s.tokens[cursor], name) && isPunctuation(s.tokens[cursor + 1], "=>")) return true;
    const close = isPunctuation(s.tokens[cursor], "(") ? (s.match[cursor] ?? -1) : -1;
    if (close < 0 || close >= index || CONTROL_WORDS.has(textAt(s, cursor - 1))) continue;
    if (s.tokens.slice(cursor, close).some((token) => isWord(token, name)) && findBodyEnd(s, close) >= index)
      return true;
  }
  return false;
}

/** Whether the function declares a variable of the name, also in a pattern (`const { pet } = args`). */
function isDeclaredInside({ s, declaration }: Reader, name: string): boolean {
  for (let index = declaration.paramsClose; index < declaration.end; index++) {
    if (!isWord(s.tokens[index], name)) continue;
    if (DECLARES_VARIABLE.has(textAt(s, index - 1))) return true;
    const open = s.block[index] ?? -1;
    if (open > declaration.paramsClose && DECLARES_VARIABLE.has(textAt(s, open - 1))) return true;
  }
  return false;
}

/** Whether the parameter named at `use` may be something else, or have other members, when it is sent. */
function mayChange({ s, declaration }: Reader, use: number): boolean {
  const range = { start: declaration.paramsClose, end: declaration.end };
  const name = textAt(s, use);
  return (
    isWrittenInHole(s, range, name) ||
    findPossibleChange(s, { ...range, name, declared: -1, use }) !== undefined
  );
}
