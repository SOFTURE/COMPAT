import { type Token, tokenize } from "../persisted-enums/tokenize.js";
import { createLineLocator } from "../text.js";
import { CONSTANT_HOLE, HTTP_METHODS, type HttpMethod, normalizePath } from "./paths.js";
import { countClosedAngles, findGenericEnd, isPunctuation, readTypeShape, type Scan } from "./type-shape.js";
import { readTypeValues, type TypeValue } from "./type-values.js";

/** One HTTP call a generated client can make. `method` is `*` when no method could be read for the path. */
export type ClientOperation = {
  method: HttpMethod | "*";
  /** Normalized path: no query, parameters as `{}`. */
  path: string;
  /** The path with every hole that no parameter fills as `CONSTANT_HOLE`; missing when it has none. */
  pathPattern?: string;
  line: number;
  /** The client function that makes the call, when it could be read. */
  functionName?: string;
  /** The type of the parameter sent as the request body and its position, when it could be read. */
  body?: { typeName: string; isOptional: boolean; index: number };
  /**
   * The function only returns the path (`getListPetsUrl`), and the requests of the client that use it are operations
   * of their own. It stands for a request of unknown method where the client's own code names it.
   */
  isPathOnly?: true;
};

export type TypeMember = {
  isOptional: boolean;
  isNullable: boolean;
  /** The named type of the member, arrays unwrapped (`Foo[]`, `Array<Foo>` → `Foo`). */
  typeName?: string;
  /**
   * The type names the member's own value may come from: `Foo` and `Bar` of `Foo | Bar<Baz>`. A name may be an
   * alias that holds `null` or `undefined`, or `?` for a type the reader does not read. None for an array, an
   * object type or a literal, which is never `null` itself.
   */
  valueTypes: string[];
  line: number;
};

/** A string where a request URL stands that no operation was read from. */
export type UnreadUrl = { text: string; line: number };

export type ClientModel = {
  operations: ClientOperation[];
  /** URL strings the reader could not turn into operations: proof that operations are missing. */
  unreadUrls: UnreadUrl[];
  /** Members of every `interface`, `class` and `type X = { ... }`, by type name. */
  types: Map<string, Map<string, TypeMember>>;
  /** Enums and unions of literals (`type Kind = "a" | "b"`): named types that never hold `null` or `undefined`. */
  literalTypes: Set<string>;
  /** What a value of each type name may be besides its type; a name the reader cannot account for is missing. */
  typeValues: Map<string, TypeValue>;
  /**
   * Client functions that other code of the generated client names: a hook or a wrapper around the call
   * (`useCreatePet` around `createPet`, `addPet` around `addPetRaw`). The client's own code reaches such
   * a function without naming it.
   */
  referencedFunctions: Set<string>;
  /**
   * By client function, the functions of the generated client that call it, directly or through each other
   * (`useCreatePet` around `createPet`). `ANY_CALLER` stands for a use outside every function, such as an alias.
   */
  wrappers: Map<string, Set<string>>;
};

/** A use of a client function that no named function of the generated client holds. */
export const ANY_CALLER = "*";

const OPENERS: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
const MEMBER_MODIFIERS = new Set([
  "public",
  "private",
  "protected",
  "readonly",
  "static",
  "declare",
  "abstract",
  "override",
]);
const NOT_A_DECLARATION = new Set(["if", "for", "while", "switch", "catch", "with", "return", "constructor"]);
/** Words before a `(` that opens no parameter list, although a block follows it. */
const CONTROL_WORDS = new Set(["if", "for", "while", "switch", "with"]);
const DECLARES_VARIABLE = new Set(["const", "let", "var"]);
const BODY_KEYS = new Set(["body", "data", "json"]);
/**
 * A path from its first `/`, in whatever characters the spec writes it (`/odata/Products({key})`): a string that is no
 * path adds an operation nobody asks about, one that is left out would read as "not called".
 */
const PATH_LITERAL = /^\/(?![/*\s])[^\n]+$/;
/** What stands in front of a path: a host (`https://api.test`, `//${host}`) or template holes (`${host}:${port}`). */
const LEADING_BASE =
  /^(?:(?:(?:[a-z][a-z\d+.-]*|\$\{\}|\{=\}):)?\/\/[^\s/?#]+|(?:\$\{\}|\{=\})(?:[:.]?(?:\$\{\}|\{=\}|\d+))*)(?=\/)/i;
/** Variables and keys that hold a request URL: `const url = ...`, `let url_ = ...`, `{ url: ... }`. */
const URL_NAME = /^(url|uri|path|endpoint)_?$/i;
/** Variables that hold the base URL of a client, whose own path is no operation. */
const BASE_NAME = /base|host|server|origin/i;
/** Functions that take a request URL besides those named by an HTTP method: `fetch`, `fetchJson`, `request`. */
const REQUEST_NAME = /^fetch|(?:fetch|request)$/i;
/** Strings with a `/` in a request that are no URL: a media type, and the `*\/api/pets` of a generated mock handler. */
const NO_URL = /^(?:\*|(?:application|audio|font|image|message|model|multipart|text|video)\/)|\s/;

function scan(text: string): Scan {
  return scanTokens(tokenize(text, "typescript"));
}

/**
 * The scan of a source, and the first line where the scanner may have lost its way: a literal nobody closed, an
 * apostrophe of JSX text, a `//` that opens no comment, or brackets that do not balance. Functions, scopes and names
 * around such a place may be missing from the scan, so it proves nothing about the file.
 */
export function scanSource(text: string): { s: Scan; doubtLine: number | undefined } {
  const doubts: number[] = [];
  const getLine = createLineLocator(text);
  const tokens = tokenize(
    text,
    "typescript",
    (start) => {
      if (!isCommentStart(text, start)) doubts.push(getLine(start));
    },
    (line) => doubts.push(line),
  );
  const s = scanTokens(tokens);
  const open = tokens.findIndex(
    (token, index) =>
      token.kind === "punctuation" && "()[]{}".includes(token.text) && (s.match[index] ?? -1) < 0,
  );
  if (open >= 0) doubts.push((tokens[open] as Token).line);
  return { s, doubtLine: doubts.length === 0 ? undefined : Math.min(...doubts) };
}

export function scanTokens(tokens: Token[]): Scan {
  const match = new Int32Array(tokens.length).fill(-1);
  const block = new Int32Array(tokens.length).fill(-1);
  const paren = new Int32Array(tokens.length).fill(-1);
  const stack: number[] = [];
  const braces: number[] = [];
  const parens: number[] = [];
  tokens.forEach((token, index) => {
    block[index] = braces.at(-1) ?? -1;
    paren[index] = parens.at(-1) ?? -1;
    if (token.kind !== "punctuation") return;
    if (OPENERS[token.text] !== undefined) {
      stack.push(index);
      if (token.text === "{") braces.push(index);
      if (token.text === "(") parens.push(index);
      return;
    }
    if (token.text !== ")" && token.text !== "}" && token.text !== "]") return;
    // Unbalanced input: drop openers until the matching kind, so one stray bracket stays local.
    while (stack.length > 0) {
      const open = stack.pop() as number;
      if (tokens[open]?.text === "{") braces.pop();
      if (tokens[open]?.text === "(") parens.pop();
      if (OPENERS[tokens[open]?.text ?? ""] === token.text) {
        match[open] = index;
        match[index] = open;
        break;
      }
    }
  });
  return { tokens, match, block, paren };
}

function toMethod(text: string | undefined): HttpMethod | undefined {
  const lower = text?.toLowerCase();
  return (HTTP_METHODS as readonly string[]).includes(lower ?? "") ? (lower as HttpMethod) : undefined;
}

/** Skips a generic argument list that ends at `close` (a `>` or `>>`), returning the index of its `<`. */
function skipGenericBackwards(tokens: Token[], close: number): number {
  let depth = 0;
  for (let index = close; index >= 0; index--) {
    depth += countClosedAngles(tokens[index]);
    if (isPunctuation(tokens[index], "<") && --depth === 0) return index;
  }
  return -1;
}

type JoinedPath = {
  path: string;
  /** Longer paths that a string inside a hole or an operand may give: `/pets/{}` of `` `/pets${id ? `/${id}` : ""}` ``. */
  alternatives: string[];
  /** The index after the expression. */
  end: number;
};

/** Reads `"/a/" + id + "/b"` starting at a path literal. */
function readConcatenatedPath(s: Scan, start: number): JoinedPath {
  const first = s.tokens[start] as Token;
  return readOperands(s, start + 1, { path: readPathText(first) ?? "", alternatives: readHolePaths(first) });
}

/** Adds the operands `+ id + "/b"` that follow a path from `start` on. */
function readOperands(s: Scan, start: number, before: Omit<JoinedPath, "end">): JoinedPath {
  const alternatives = [...before.alternatives];
  let { path } = before;
  let index = start;
  while (isPunctuation(s.tokens[index], "+")) {
    index++;
    const operand = s.tokens[index];
    if (operand?.kind === "string") {
      path += operand.text;
      index++;
      continue;
    }
    // A non-literal operand is a path parameter; skip it up to the next `+` or the end of the expression.
    const from = index;
    while (index < s.tokens.length) {
      const token = s.tokens[index] as Token;
      if (token.kind === "punctuation") {
        if (["+", ",", ";", ")", "}", "]"].includes(token.text)) break;
        if (OPENERS[token.text] !== undefined && (s.match[index] ?? -1) > index) {
          index = s.match[index] as number;
        }
      }
      index++;
    }
    for (const part of s.tokens.slice(from, index)) {
      const inner = readPathText(part);
      if (inner !== undefined) alternatives.push(path + inner);
    }
    path += isParameterHole(s, start - 1, s.tokens.slice(from, index)) ? "{}" : CONSTANT_HOLE;
  }
  return { path, alternatives, end: index };
}

/** The holes of a template literal, each with its source and the text on both sides. */
function findHoles(token: Token): { before: string; source: string; after: string }[] {
  if (token.holes === undefined) return [];
  const marks = [...token.text.matchAll(/\$\{\}|\{=\}/g)];
  return token.holes.map((source, index) => {
    const start = marks[index]?.index ?? token.text.length;
    return { before: token.text.slice(0, start), source, after: token.text.slice(start + 3) };
  });
}

/**
 * The scan with every hole of a template literal that no parameter fills written as `CONSTANT_HOLE` in its text. A hole
 * at the start, usually the base URL, stays: nothing in front of the path is compared.
 */
function markConstantHoles(s: Scan): Scan {
  const tokens = s.tokens.map((token, index) => {
    if (token.holes === undefined || !token.text.includes("/")) return token;
    const parts = findHoles(token);
    const isConstant = parts.map(
      ({ before, source }) =>
        before.includes("/") && !isParameterHole(s, index, tokenize(source, "typescript")),
    );
    if (!isConstant.includes(true)) return token;
    let hole = 0;
    const text = token.text.replace(/\$\{\}/g, (mark) => (isConstant[hole++] ? CONSTANT_HOLE : mark));
    return { ...token, text };
  });
  return { ...s, tokens };
}

/**
 * Whether the value of an expression at `index` may come from a parameter of a function around it, directly or through
 * a variable declared there (`const { petId } = props`), or from a loop.
 */
function isParameterHole(s: Scan, index: number, expression: readonly Token[]): boolean {
  const names = new Set<string>();
  const addNames = (tokens: readonly Token[]) => {
    for (const [at, token] of tokens.entries()) {
      const isMember = isPunctuation(tokens[at - 1], ".") || isPunctuation(tokens[at - 1], "?.");
      if (token.kind === "identifier" && !isMember && token.text !== "this") names.add(token.text);
      for (const hole of token.holes ?? []) addNames(tokenize(hole, "typescript"));
    }
  };
  addNames(expression);
  for (let cursor = index - 1; cursor >= 0 && names.size > 0; cursor--) {
    const token = s.tokens[cursor] as Token;
    if (isPunctuation(token, "}") && !isPunctuation(s.tokens[cursor + 1], "=")) {
      // Nothing declared in a block that ends before the expression reaches it.
      cursor = Math.min(cursor, s.match[cursor] ?? cursor);
      if (cursor < 0) return false;
      continue;
    }
    if (isPunctuation(token, "(")) {
      const close = s.match[cursor] ?? -1;
      if (close < 0 || close >= index || CONTROL_WORDS.has(s.tokens[cursor - 1]?.text ?? "")) continue;
      const isBound = s.tokens
        .slice(cursor + 1, close)
        .some(
          (item, at, list) =>
            item.kind === "identifier" && names.has(item.text) && !isPunctuation(list[at - 1], "="),
        );
      if (isBound && findBodyEnd(s, close) >= index) return true;
      continue;
    }
    // A top-level statement starts here: no function around the expression starts before it.
    if (s.block[cursor] === -1 && s.paren[cursor] === -1 && (token.text === ";" || token.text === "export")) {
      return false;
    }
    if (token.kind !== "identifier" || !names.has(token.text)) continue;
    // `id => ...`: a parameter without parentheses.
    if (isPunctuation(s.tokens[cursor + 1], "=>") && findBodyEnd(s, cursor) >= index) return true;
    const open = s.block[cursor] ?? -1;
    const isPattern = DECLARES_VARIABLE.has(s.tokens[open - 1]?.text ?? "");
    if (!isPattern && !DECLARES_VARIABLE.has(s.tokens[cursor - 1]?.text ?? "")) continue;
    const scope = isPattern ? (s.block[open] ?? -1) : open;
    if (scope >= 0 && (s.match[scope] ?? -1) < index) continue;
    const after = (isPattern ? (s.match[open] ?? cursor) : cursor) + 1;
    if (["of", "in"].includes(s.tokens[after]?.text ?? "")) return true;
    addNames(s.tokens.slice(after, findExpressionEnd(s, after)));
  }
  return false;
}

/**
 * The paths a template literal may stand for besides its own text: a path inside a hole, after the text in front of
 * that hole (`` `${cached ? "/api/pets" : url}` ``).
 */
function readHolePaths(token: Token): string[] {
  const paths: string[] = [];
  for (const { before, source } of findHoles(token)) {
    for (const inner of tokenize(source, "typescript")) {
      const text = readPathText(inner);
      if (text !== undefined) paths.push(readPath(before + text) ?? text);
      paths.push(...readHolePaths(inner));
    }
  }
  return paths;
}

/** The name called by the `(` at `open`, before its type arguments: `get` of `this.http.get<T>(`. */
function readCalleeName(s: Scan, open: number): string | undefined {
  let callee = open - 1;
  if (countClosedAngles(s.tokens[callee]) > 0) callee = skipGenericBackwards(s.tokens, callee) - 1;
  const token = s.tokens[callee];
  return token?.kind === "identifier" ? token.text : undefined;
}

/** `axios.post("/x")`, `client.POST("/x")`, `this.http.get<T>("/x")`: the method named by the callee. */
function readCalleeMethod(s: Scan, pathIndex: number): HttpMethod | undefined {
  return isPunctuation(s.tokens[pathIndex - 1], "(") ? toMethod(readCalleeName(s, pathIndex - 1)) : undefined;
}

/** Methods declared under an openapi-typescript `paths` key: `"/x": { get: ...; put?: never }`. */
function readPathsKeyMethods(s: Scan, pathIndex: number): HttpMethod[] | undefined {
  if (!isPunctuation(s.tokens[pathIndex + 1], ":") || !isPunctuation(s.tokens[pathIndex + 2], "{")) {
    return undefined;
  }
  const open = pathIndex + 2;
  const close = s.match[open] ?? -1;
  if (close < 0) return undefined;
  const methods: HttpMethod[] = [];
  for (let index = open + 1; index < close; index++) {
    if (s.block[index] !== open) continue;
    const method = s.tokens[index]?.kind === "identifier" ? toMethod(s.tokens[index]?.text) : undefined;
    if (method === undefined) continue;
    let next = index + 1;
    if (isPunctuation(s.tokens[next], "?")) next++;
    if (!isPunctuation(s.tokens[next], ":")) continue;
    if (s.tokens[next + 1]?.kind === "identifier" && s.tokens[next + 1]?.text === "never") continue;
    methods.push(method);
  }
  return methods;
}

/** `method: "POST"`, `method = "POST"` or `request("post", ...)` inside a block, nearest to `near` first. */
function findMethodInBlock(s: Scan, open: number, near: number): HttpMethod | undefined {
  const close = open < 0 ? s.tokens.length : (s.match[open] ?? -1);
  if (close < 0) return undefined;
  let best: { method: HttpMethod; distance: number } | undefined;
  for (let index = open + 1; index < close; index++) {
    const token = s.tokens[index] as Token;
    if (token.kind !== "string") continue;
    const method = toMethod(token.text);
    if (method === undefined) continue;
    const previous = s.tokens[index - 1];
    const isKeyed =
      (isPunctuation(previous, ":") || isPunctuation(previous, "=")) &&
      s.tokens[index - 2]?.kind === "identifier" &&
      s.tokens[index - 2]?.text === "method";
    const isFirstArgument =
      isPunctuation(previous, "(") &&
      s.tokens[index - 2]?.kind === "identifier" &&
      s.tokens[index - 2]?.text === "request";
    if (!isKeyed && !isFirstArgument) continue;
    const distance = Math.abs(index - near);
    if (best === undefined || distance < best.distance) best = { method, distance };
  }
  return best?.method;
}

function countPathLiterals(s: Scan, open: number): number {
  const close = s.match[open] ?? -1;
  let count = 0;
  for (let index = open + 1; index < close; index++) {
    if (isPathLiteral(s.tokens[index])) count++;
  }
  return count;
}

function isPathLiteral(token: Token | undefined): boolean {
  return readPathText(token) !== undefined;
}

/** The path a string token holds, without the host or the template holes in front, or `undefined` when it is not a path. */
function readPathText(token: Token | undefined): string | undefined {
  return token?.kind === "string" ? readPath(token.text) : undefined;
}

function readPath(text: string): string | undefined {
  const path = text.replace(LEADING_BASE, "");
  return path.length > 1 && PATH_LITERAL.test(path) ? path : undefined;
}

/**
 * The method for a path literal from the code around it: the call it is an argument of
 * (`fetch("/x", { method })`), then its own block, then the block enclosing that one.
 */
function readBlockMethod(s: Scan, pathIndex: number): HttpMethod | undefined {
  const inner = s.block[pathIndex] ?? -1;
  const call = s.paren[pathIndex] ?? -1;
  if (call > inner) {
    const argument = findMethodInBlock(s, call, pathIndex);
    if (argument !== undefined) return argument;
  }
  if (inner < 0) return undefined;
  const own = findMethodInBlock(s, inner, pathIndex);
  if (own !== undefined) return own;
  const outer = s.block[inner] ?? -1;
  if (outer < 0 || countPathLiterals(s, outer) > 1) return undefined;
  return findMethodInBlock(s, outer, pathIndex);
}

type Declaration = { name: string; nameIndex: number; paramsOpen: number; paramsClose: number; end: number };

/** Tokens after which `{` opens an object type, not a function body: `(): { a: string } {`. */
const TYPE_CONTINUES = new Set([":", "|", "&", "<", ",", "=>"]);
/** Tokens that end an expression, so a `:` before them was no return type: `c ? f(x) : y;`. */
const EXPRESSION_END = new Set([";", ",", ")", "]", "}", "="]);

/**
 * The index that ends the body of the function whose parameter list closes at `close`: the closing brace of
 * `(...) {`, `(...): T {` and `(...) => {`, or the end of the expression of `(...) => value`. -1 when the
 * parentheses are no function's, such as a call followed by the `:` of a conditional.
 */
function findBodyEnd(s: Scan, close: number): number {
  let cursor = close + 1;
  if (isPunctuation(s.tokens[cursor], ":")) {
    // A return type runs to the `=>` or the `{` of the body.
    let angles = 0;
    for (cursor++; cursor < s.tokens.length; cursor++) {
      const token = s.tokens[cursor] as Token;
      if (token.kind !== "punctuation") continue;
      if (token.text === "<") angles++;
      else if (countClosedAngles(token) > 0) angles = Math.max(0, angles - countClosedAngles(token));
      else if (angles > 0) continue;
      else if (token.text === "=>") break;
      else if (token.text === "{" && !TYPE_CONTINUES.has(s.tokens[cursor - 1]?.text ?? "")) break;
      else if (EXPRESSION_END.has(token.text)) return -1;
      else if (OPENERS[token.text] !== undefined) {
        const end = s.match[cursor] ?? -1;
        if (end < 0) return -1;
        cursor = end;
      }
    }
  }
  if (isPunctuation(s.tokens[cursor], "{")) return s.match[cursor] ?? -1;
  if (!isPunctuation(s.tokens[cursor], "=>")) return -1;
  if (isPunctuation(s.tokens[cursor + 1], "{")) return s.match[cursor + 1] ?? -1;
  return findExpressionEnd(s, cursor + 1);
}

/**
 * The nearest function or method declared before `index` that contains it: `name(...) {`,
 * `name(...): T {`, `function name(...)`, `name = (...) =>`, `name: async (...) =>`. An option of a call
 * (`useMutation({ mutationFn: (d) => ... })`) is no function of the client; the one around it is.
 */
function findDeclaration(s: Scan, index: number): Declaration | undefined {
  for (let open = index - 1; open >= 0; open--) {
    if (!isPunctuation(s.tokens[open], "(")) continue;
    const close = s.match[open] ?? -1;
    if (close < 0 || close >= index) continue;
    const end = findBodyEnd(s, close);
    if (end < index) continue;
    let nameIndex = open - 1;
    if (countClosedAngles(s.tokens[nameIndex]) > 0) nameIndex = skipGenericBackwards(s.tokens, nameIndex) - 1;
    if (s.tokens[nameIndex]?.text === "async") nameIndex--;
    const isKey = isPunctuation(s.tokens[nameIndex], ":");
    if (isKey || isPunctuation(s.tokens[nameIndex], "=")) nameIndex--;
    const name = s.tokens[nameIndex];
    if (isKey && isCallOption(s, nameIndex)) continue;
    if (name?.kind !== "identifier" || NOT_A_DECLARATION.has(name.text)) continue;
    return { name: name.text, nameIndex, paramsOpen: open, paramsClose: close, end };
  }
  return undefined;
}

/** Whether the key at `index` belongs to an object literal passed to a call. */
function isCallOption(s: Scan, index: number): boolean {
  const before = s.tokens[(s.block[index] ?? -1) - 1];
  return isPunctuation(before, "(") || isPunctuation(before, ",");
}

type Parameter = { name: string; isOptional: boolean; typeTokens: Token[] };

/** Splits `(a: string, body?: Foo | undefined, ...)` into parameters. */
function readParameters(s: Scan, open: number, close: number): Parameter[] {
  const parameters: Parameter[] = [];
  let index = open + 1;
  while (index < close) {
    while (MEMBER_MODIFIERS.has(s.tokens[index]?.text ?? "")) index++;
    const name = s.tokens[index];
    const end = findListEnd(s, index, close);
    if (name?.kind === "identifier") {
      let cursor = index + 1;
      const isOptional = isPunctuation(s.tokens[cursor], "?");
      if (isOptional) cursor++;
      const typeTokens = isPunctuation(s.tokens[cursor], ":") ? s.tokens.slice(cursor + 1, end) : [];
      const defaultAt = typeTokens.findIndex((token) => isPunctuation(token, "="));
      parameters.push({
        name: name.text,
        isOptional: isOptional || defaultAt >= 0,
        typeTokens: defaultAt >= 0 ? typeTokens.slice(0, defaultAt) : typeTokens,
      });
    }
    index = end + 1;
  }
  return parameters;
}

/** Index of the `,` ending a list item that starts at `start`, or `close`; skips brackets and generics. */
function findListEnd(s: Scan, start: number, close: number): number {
  let angles = 0;
  for (let index = start; index < close; index++) {
    const token = s.tokens[index] as Token;
    if (token.kind !== "punctuation") continue;
    if (OPENERS[token.text] !== undefined && (s.match[index] ?? -1) > index) {
      index = s.match[index] as number;
      continue;
    }
    if (token.text === "<") angles++;
    else if (countClosedAngles(token) > 0) angles = Math.max(0, angles - countClosedAngles(token));
    else if (token.text === "," && angles === 0) return index;
  }
  return close;
}

/** Which parameter a call sends as its body: one named in `JSON.stringify(x)`, `data: x`, `body: x`, or one called `body`. */
function readBody(s: Scan, declaration: Declaration): ClientOperation["body"] {
  const parameters = readParameters(s, declaration.paramsOpen, declaration.paramsClose);
  const names = new Set(parameters.map((parameter) => parameter.name));
  let sent: string | undefined;
  for (let index = declaration.paramsClose + 1; index < declaration.end && sent === undefined; index++) {
    const token = s.tokens[index] as Token;
    if (token.kind !== "identifier" || !names.has(token.text)) continue;
    const previous = s.tokens[index - 1];
    const isStringified =
      isPunctuation(previous, "(") &&
      s.tokens[index - 2]?.text === "stringify" &&
      [")", ","].some((end) => isPunctuation(s.tokens[index + 1], end));
    const isKeyed = isPunctuation(previous, ":") && BODY_KEYS.has(s.tokens[index - 2]?.text ?? "");
    if (isStringified || isKeyed) sent = token.text;
  }
  const index = parameters.findIndex((candidate) => candidate.name === (sent ?? "body"));
  const parameter = parameters[index];
  if (parameter === undefined) return undefined;
  const shape = readTypeShape(parameter.typeTokens);
  if (shape.typeName === undefined) return undefined;
  return {
    typeName: shape.typeName,
    isOptional: parameter.isOptional || shape.isUndefinable || shape.isNullable,
    index,
  };
}

/** Whether the string is the default of a base URL: `baseUrl ?? "https://api.test/v1"`, `BASE_PATH = "https://..."`. */
function isBaseUrl(s: Scan, index: number): boolean {
  if (!/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test((s.tokens[index] as Token).text)) return false;
  let cursor = index - 1;
  while (["=", ":", "?", "|"].some((operator) => isPunctuation(s.tokens[cursor], operator))) cursor--;
  const name = s.tokens[cursor];
  return cursor < index - 1 && name?.kind === "identifier" && BASE_NAME.test(name.text);
}

/** Whether the string is the path `/` of a request, and not a separator (`parts.join("/")`, `base + "/" + id`). */
function isRootPath(s: Scan, index: number): boolean {
  if ((s.tokens[index] as Token).text.replace(LEADING_BASE, "") !== "/") return false;
  if (isPunctuation(s.tokens[index + 1], "+")) return false;
  if (isPunctuation(s.tokens[index + 1], ":") && isPunctuation(s.tokens[index + 2], "{")) return true;
  const declaration = findDeclaration(s, index);
  if (declaration !== undefined && readPathRole(s, index, declaration) === "url") return true;
  if (findRequestStrings(s, s.paren[index] ?? -1).includes(index)) return true;
  let start = index - 1;
  while (start >= 0 && !["=", ":"].some((sign) => isPunctuation(s.tokens[start], sign))) {
    // A bracket or the end of a statement: the string is assigned to nothing here.
    if ([";", "(", "[", "{", ","].some((sign) => isPunctuation(s.tokens[start], sign))) return false;
    start--;
  }
  return URL_NAME.test(s.tokens[start - 1]?.text ?? "");
}

type OperationRead = {
  operations: ClientOperation[];
  /** Indexes of the string tokens the operations were read from. */
  read: Set<number>;
  /** Indexes of the name tokens of the functions the operations were read from. */
  declared: Set<number>;
};

function readOperations(s: Scan): OperationRead {
  const operations: ClientOperation[] = [];
  const returned: ReturnedPath[] = [];
  const read = new Set<number>();
  const declared = new Set<number>();
  // Literals inside a concatenation already read are not operations of their own.
  let consumedUntil = 0;
  for (let index = 0; index < s.tokens.length; index++) {
    const token = s.tokens[index] as Token;
    if (index < consumedUntil || token.kind !== "string" || isBaseUrl(s, index)) continue;
    const joined =
      isPathLiteral(token) || isRootPath(s, index)
        ? readConcatenatedPath(s, index)
        : { path: undefined, alternatives: readHolePaths(token), end: index + 1 };
    const written = joined.path === undefined ? joined.alternatives : [joined.path, ...joined.alternatives];
    const [path, ...others] = new Set(written.map(normalizePath));
    if (path === undefined) continue;
    consumedUntil = joined.end;
    for (let part = index; part < joined.end; part++) read.add(part);
    const keyed = readPathsKeyMethods(s, index);
    if (keyed !== undefined) {
      const methods: (HttpMethod | "*")[] = keyed.length > 0 ? keyed : ["*"];
      for (const method of methods) operations.push({ method, path, line: token.line });
      continue;
    }
    const declaration = findDeclaration(s, index);
    if (declaration !== undefined) declared.add(declaration.nameIndex);
    const role = declaration === undefined ? undefined : readPathRole(s, index, declaration);
    if (declaration === undefined || role === undefined) {
      const request = readRequest(s, index, declaration);
      for (const item of [path, ...others]) operations.push({ ...request, path: item });
    } else
      for (const item of [path, ...others])
        returned.push({ path: item, line: token.line, declaration, role });
  }
  operations.push(...readReturnedPaths(s, returned, { operations, declared }));
  operations.sort((a, b) => a.line - b.line);
  return { operations: operations.map(toPlainPath), read, declared };
}

/** The operation with its constant holes as parameters in `path`, and as they are in `pathPattern`. */
function toPlainPath(operation: ClientOperation): ClientOperation {
  if (!operation.path.includes(CONSTANT_HOLE)) return operation;
  return { ...operation, path: operation.path.replaceAll(CONSTANT_HOLE, "{}"), pathPattern: operation.path };
}

/** The request made at `index`, but for its path: the method, and the function around it with its body. */
function readRequest(
  s: Scan,
  index: number,
  declaration: Declaration | undefined,
): Omit<ClientOperation, "path"> {
  const method = readCalleeMethod(s, index) ?? readBlockMethod(s, index) ?? "*";
  const request: Omit<ClientOperation, "path"> = { method, line: (s.tokens[index] as Token).line };
  if (declaration === undefined) return request;
  request.functionName = declaration.name;
  const body = readBody(s, declaration);
  if (body !== undefined) request.body = body;
  return request;
}

/** A path that a function returns as its value: the URL of a request (`url`) or a part of a cache key (`key`). */
type ReturnedPath = { path: string; line: number; declaration: Declaration; role: "url" | "key" };

/**
 * What a path literal is when the function around it returns it and makes no request with it: the URL of
 * ``getListPetsUrl = () => `/api/pets` ``, or an item of the array a `...Key` function returns
 * (``getListPetsQueryKey = () => [`/api/pets`]``). `undefined` for any other place, such as an argument.
 */
function readPathRole(s: Scan, index: number, declaration: Declaration): ReturnedPath["role"] | undefined {
  let role: ReturnedPath["role"] = "url";
  for (let cursor = index - 1; cursor > declaration.paramsClose; cursor--) {
    const token = s.tokens[cursor] as Token;
    if (token.kind === "identifier" && token.text === "return") return role;
    if (token.kind !== "punctuation") continue;
    if (token.text === "=>") return role;
    const isComparison = ["=", "!", "<", ">"].some((sign) => isPunctuation(s.tokens[cursor - 1], sign));
    if (token.text === "=" && isComparison) {
      while (["=", "!", "<", ">"].some((sign) => isPunctuation(s.tokens[cursor - 1], sign))) cursor--;
      continue;
    }
    if (["=", ";", "{", "}"].includes(token.text)) return undefined;
    const open = s.match[cursor] ?? -1;
    if (open >= 0 && open < cursor) cursor = open;
    else if (token.text === "(") {
      const before = s.tokens[cursor - 1];
      const isGroup =
        before?.kind === "punctuation" ? ![")", "]", ">"].includes(before.text) : before?.text === "return";
      if (!isGroup) return undefined;
    } else if (token.text === "[") {
      if (role === "key" || !/key$/i.test(declaration.name)) return undefined;
      role = "key";
    } else if (token.text === "," && role !== "key" && !isInArray(s, cursor)) return undefined;
  }
  return undefined;
}

/** Whether the innermost bracket open at `index` is a `[`. */
function isInArray(s: Scan, index: number): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const open = s.match[cursor] ?? -1;
    if (open > cursor) return isPunctuation(s.tokens[cursor], "[");
    if (open >= 0) cursor = open;
  }
  return false;
}

/** How many functions may return each other's path (`getPetUrl` called by `getPhotoUrl`) before the reader gives up. */
const MAX_RETURNED_THROUGH = 4;

/**
 * The operations behind the paths that functions return. A URL counts for every function that calls the one returning
 * it (`fetch(getListPetsUrl(), { method: "GET" })`), with that function's method and body; when a use of it is no
 * call, or none is found, the function itself stands for a request of unknown method. A cache key is no request
 * when a request of the client to its path is named in it (`getListPetsQueryKey` of `listPets`); of any other key a
 * fetcher may take its URL.
 */
function readReturnedPaths(
  s: Scan,
  returned: readonly ReturnedPath[],
  { operations, declared }: Pick<OperationRead, "operations" | "declared">,
): ClientOperation[] {
  const found: ClientOperation[] = [];
  const keys = returned.filter(({ role }) => role === "key");
  const seen = new Set<string>();
  let urls = returned.filter(({ role }) => role === "url");
  for (let round = 0; urls.length > 0; round++) {
    const next: ReturnedPath[] = [];
    const uses = findCallSites(s, new Set(urls.map(({ declaration }) => declaration.name)), declared);
    for (const { path, line, declaration } of urls) {
      const sites = (round < MAX_RETURNED_THROUGH ? (uses.get(declaration.name) ?? []) : [])
        .map((site) => ({ ...site, caller: findDeclaration(s, site.index) }))
        .filter(({ caller }) => caller?.nameIndex !== declaration.nameIndex);
      found.push({
        method: "*",
        path,
        line,
        functionName: declaration.name,
        ...(sites.length > 0 ? { isPathOnly: true } : {}),
      });
      for (const { index, suffix, caller } of sites) {
        const joined = normalizePath(path + suffix);
        const key = JSON.stringify([index, joined]);
        if (seen.has(key)) continue;
        seen.add(key);
        if (caller !== undefined) declared.add(caller.nameIndex);
        const role = caller === undefined ? undefined : readPathRole(s, index, caller);
        if (caller === undefined || role === undefined) {
          found.push({ ...readRequest(s, index, caller), path: joined });
        } else {
          const passed = { path: joined, line: (s.tokens[index] as Token).line, declaration: caller, role };
          (role === "key" ? keys : next).push(passed);
        }
      }
    }
    urls = next;
  }
  const requests = [...operations, ...found].filter(({ method }) => method !== "*");
  for (const { path, line, declaration } of keys) {
    const keyName = declaration.name.toLowerCase();
    const isOfRequest = requests.some(
      ({ functionName = "?", path: requested }) =>
        requested === path && keyName.includes(functionName.toLowerCase()),
    );
    if (!isOfRequest) found.push({ method: "*", path, line, functionName: declaration.name });
  }
  return found;
}

/** A call of a function that returns a path, and what the caller adds behind that path. */
type CallSite = { index: number; suffix: string };

/** Every call of the named functions; no entry for a name that is also used other than called. */
function findCallSites(
  s: Scan,
  names: ReadonlySet<string>,
  declared: ReadonlySet<number>,
): Map<string, CallSite[]> {
  const sites = new Map<string, CallSite[]>();
  const passedOn = new Set<string>();
  const add = (name: string, site: CallSite) => {
    const known = sites.get(name);
    if (known === undefined) sites.set(name, [site]);
    else known.push(site);
  };
  s.tokens.forEach((token, index) => {
    for (const { source, after } of findHoles(token)) {
      for (const name of readIdentifiers(source)) if (names.has(name)) add(name, { index, suffix: after });
    }
    if (token.kind !== "identifier" || !names.has(token.text) || declared.has(index)) return;
    const isType = s.tokens[index - 1]?.kind === "identifier" && s.tokens[index - 1]?.text === "typeof";
    if (isType || isDeclarationName(s, index) || isModuleListName(s, index)) return;
    const close = isPunctuation(s.tokens[index + 1], "(") ? (s.match[index + 1] ?? -1) : -1;
    if (close < 0) passedOn.add(token.text);
    else add(token.text, { index, suffix: readOperands(s, close + 1, { path: "", alternatives: [] }).path });
  });
  for (const name of passedOn) sites.delete(name);
  return sites;
}

/** Tokens a member or statement can follow, so `name(...): T` after one declares `name` instead of calling it. */
const MEMBER_START = new Set([
  "{",
  "}",
  ";",
  ",",
  "async",
  "public",
  "private",
  "protected",
  "static",
  "override",
  "readonly",
]);

/**
 * Whether the identifier at `index` declares a function or method of that name: `function name`,
 * `name(...) {`, `name(...): T` where a member can start, `name = (...) =>`, `name: async (...) =>`.
 * Anything else names an existing function, so a doubt reads as a reference.
 */
function isDeclarationName(s: Scan, index: number): boolean {
  const before = s.tokens[index - 1];
  if (before?.kind === "identifier" && before.text === "function") return true;
  const isMemberStart = before === undefined || (before.kind !== "string" && MEMBER_START.has(before.text));
  let cursor = index + 1;
  const isAssigned = isPunctuation(s.tokens[cursor], "=");
  // `cond ? name : (x) => y` names the function; a key of an object or a type starts a member.
  const isKey = isPunctuation(s.tokens[cursor], ":") && isMemberStart;
  if (isAssigned || isKey) {
    cursor++;
    if (s.tokens[cursor]?.kind === "identifier" && s.tokens[cursor]?.text === "async") cursor++;
    if (s.tokens[cursor]?.kind === "identifier" && s.tokens[cursor]?.text === "function") return true;
    if (isPunctuation(s.tokens[cursor], "<")) cursor = findGenericEnd(s.tokens, cursor) + 1;
  }
  if (!isPunctuation(s.tokens[cursor], "(")) return false;
  const close = s.match[cursor] ?? -1;
  if (close < 0) return false;
  const after = s.tokens[close + 1];
  if (isAssigned || isKey) return isPunctuation(after, "=>") || isPunctuation(after, ":");
  if (isPunctuation(after, "{")) return true;
  return isPunctuation(after, ":") && isMemberStart;
}

/** Whether the identifier at `index` is a plain name of an `import { ... }` or `export { ... }` list. */
function isModuleListName(s: Scan, index: number): boolean {
  const open = s.block[index] ?? -1;
  if (open < 0) return false;
  let keyword = open - 1;
  if (s.tokens[keyword]?.kind === "identifier" && s.tokens[keyword]?.text === "type") keyword--;
  const isList =
    s.tokens[keyword]?.kind === "identifier" && ["import", "export"].includes(s.tokens[keyword]?.text ?? "");
  // `export { createPet as create }` gives the function another name, under which the client's code calls it.
  const isRenamed = s.tokens[index + 1]?.kind === "identifier" && s.tokens[index + 1]?.text === "as";
  return isList && !isRenamed;
}

/**
 * The operation functions the generated client itself names outside their own declarations: called by a
 * hook or a wrapper, passed on, or exported under another name. Such a function is reachable from the
 * client's own code although that code never names it.
 */
function findReferencedFunctions(s: Scan, { operations, declared }: OperationRead): Set<string> {
  const names = new Set(
    operations.flatMap(({ functionName, isPathOnly }) => (isPathOnly ? [] : (functionName ?? []))),
  );
  const referenced = new Set<string>();
  s.tokens.forEach((token, index) => {
    for (const hole of token.holes ?? []) {
      for (const identifier of readIdentifiers(hole)) if (names.has(identifier)) referenced.add(identifier);
    }
    if (token.kind !== "identifier" || !names.has(token.text) || declared.has(index)) return;
    if (!isDeclarationName(s, index) && !isModuleListName(s, index)) referenced.add(token.text);
  });
  return referenced;
}

/** Whether the identifier at `index` is the key of a member: `pets: Pet[]`, `pets?: Pet[]`, `pets!: Pet[]`. */
function isMemberKey(s: Scan, index: number): boolean {
  const before = s.tokens[index - 1];
  if (before === undefined || before.kind === "string" || !MEMBER_START.has(before.text)) return false;
  const isMarked = isPunctuation(s.tokens[index + 1], "?") || isPunctuation(s.tokens[index + 1], "!");
  return isPunctuation(s.tokens[index + (isMarked ? 2 : 1)], ":");
}

/**
 * Whether the identifier at `index` is a member of an object under its own name (`return { createPet, listPets }`),
 * so the client's code still has to name it. An object passed to a call may be called there, so it does not count.
 */
function isOwnNameMember(s: Scan, index: number): boolean {
  const isShorthand =
    ["{", ","].includes(s.tokens[index - 1]?.text ?? "") &&
    ["}", ","].includes(s.tokens[index + 1]?.text ?? "");
  if (!isShorthand) return false;
  let open = index - 1;
  while (open >= 0 && !isPunctuation(s.tokens[open], "{")) {
    const { text } = s.tokens[open] as Token;
    if (text === "(" || text === "[") return false;
    const start = s.match[open] ?? -1;
    open = start >= 0 && start < open ? start - 1 : open - 1;
  }
  const isArrowResult = isPunctuation(s.tokens[open - 1], "(") && isPunctuation(s.tokens[open - 2], "=>");
  return isArrowResult || !["(", ",", "["].includes(s.tokens[open - 1]?.text ?? "");
}

/** Whether the `{` at `open` starts the body of `class Name ... {`. */
function isClassBody(s: Scan, open: number): boolean {
  for (let index = open - 1; index >= 0; index--) {
    const token = s.tokens[index] as Token;
    if (token.kind === "identifier" && token.text === "class") return true;
    if (token.kind === "punctuation" && [";", "{", "}", ")", "=>", "="].includes(token.text)) return false;
  }
  return false;
}

/**
 * The outermost function around `index`, so that a helper inside a hook (`const mutationFn = ...`) reads as the
 * hook the client's code calls.
 */
function findOuterFunction(s: Scan, index: number): string {
  let name = ANY_CALLER;
  for (let at = findDeclaration(s, index); at !== undefined; at = findDeclaration(s, at.nameIndex)) {
    name = at.name;
    // Nothing holds a top-level function or a method of a top-level class; looking would read the file before it.
    if (s.paren[at.nameIndex] !== -1) continue;
    const block = s.block[at.nameIndex] ?? -1;
    if (block === -1 || (s.block[block] === -1 && isClassBody(s, block))) break;
  }
  return name;
}

/** See `ClientModel.wrappers`. A `typeof createPet`, a declaration and a member under its own name call nothing. */
function findWrappers(s: Scan, referenced: ReadonlySet<string>): Map<string, Set<string>> {
  const uses = new Map<string, number[]>();
  const addUse = (name: string, index: number) => {
    const known = uses.get(name);
    if (known === undefined) uses.set(name, [index]);
    else known.push(index);
  };
  s.tokens.forEach((token, index) => {
    for (const hole of token.holes ?? []) for (const name of readIdentifiers(hole)) addUse(name, index);
    if (token.kind === "identifier") addUse(token.text, index);
  });
  const callers = new Map<string, Set<string>>();
  const findDirect = (name: string): Set<string> => {
    let direct = callers.get(name);
    if (direct !== undefined) return direct;
    direct = new Set();
    callers.set(name, direct);
    for (const index of uses.get(name) ?? []) {
      const isType = s.tokens[index - 1]?.kind === "identifier" && s.tokens[index - 1]?.text === "typeof";
      if (isType || isDeclarationName(s, index) || isModuleListName(s, index)) continue;
      if (isMemberKey(s, index) || isOwnNameMember(s, index)) continue;
      direct.add(findOuterFunction(s, index));
    }
    return direct;
  };
  const wrappers = new Map<string, Set<string>>();
  for (const name of referenced) {
    const found = new Set<string>();
    const pending = [name];
    for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
      for (const caller of findDirect(current)) {
        if (caller === name || found.has(caller)) continue;
        found.add(caller);
        if (caller !== ANY_CALLER) pending.push(caller);
      }
    }
    if (found.size > 0) wrappers.set(name, found);
  }
  return wrappers;
}

/**
 * Strings with a `/` that no operation was read from although they stand where a request URL does: assigned to a URL
 * variable or key (`const url = ...`, `url: ...`), passed to a request (`axios.get("api/pets")`), or a key of the
 * openapi-typescript `paths`. Such a string is a request the reader missed, so the caller must not treat its operation
 * as "not called".
 */
function findUnreadUrls(s: Scan, read: Set<number>): UnreadUrl[] {
  const found = new Set<number>();
  const add = (index: number) => {
    const token = s.tokens[index] as Token;
    if (token.kind === "string" && token.text.includes("/") && !read.has(index)) found.add(index);
  };
  let assignedUntil = 0;
  for (let index = 0; index < s.tokens.length; index++) {
    const token = s.tokens[index] as Token;
    if (token.kind === "string") {
      const isKey = isPunctuation(s.tokens[index + 1], ":") && isPunctuation(s.tokens[index + 2], "{");
      if (isKey && token.text.startsWith("/")) add(index);
    } else if (isPunctuation(token, "(")) {
      for (const argument of findRequestStrings(s, index)) add(argument);
    } else if (index >= assignedUntil && token.kind === "identifier" && URL_NAME.test(token.text)) {
      const operator = s.tokens[index + 1];
      const isAssigned = isPunctuation(operator, "=") && !isPunctuation(s.tokens[index + 2], "=");
      if (!isAssigned && !isPunctuation(operator, ":")) continue;
      assignedUntil = findExpressionEnd(s, index + 2);
      for (let value = index + 2; value < assignedUntil; value++) add(value);
    }
  }
  return (
    [...found]
      .sort((a, b) => a - b)
      .map((index) => s.tokens[index] as Token)
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a hole is written as in the text of the token.
      .map(({ text, line }) => ({ text: text.replaceAll(CONSTANT_HOLE, "${}"), line }))
  );
}

/** The strings that may be the URL of the request whose arguments open at `open`; none when it is no request. */
function findRequestStrings(s: Scan, open: number): number[] {
  const close = s.match[open] ?? -1;
  const name = readCalleeName(s, open);
  if (name === undefined || close < 0) return [];
  const isRequest = REQUEST_NAME.test(name);
  if (!isRequest && toMethod(name) === undefined) return [];
  const strings: number[] = [];
  for (let index = open + 1; index < close; index++) {
    const token = s.tokens[index] as Token;
    // Only `request("post", "/x")` takes the URL after its first argument.
    if (!isRequest && isPunctuation(token, ",")) break;
    if (token.kind === "string" && !NO_URL.test(token.text)) strings.push(index);
    if (token.kind === "punctuation" && OPENERS[token.text] !== undefined) {
      index = Math.max(index, s.match[index] ?? index);
    }
  }
  return strings;
}

/** Index after an expression starting at `start`: a `,` or `;` at its depth, an unmatched closer, or a new statement line. */
function findExpressionEnd(s: Scan, start: number): number {
  for (let index = start; index < s.tokens.length; index++) {
    const token = s.tokens[index] as Token;
    const previous = s.tokens[index - 1] as Token;
    if (index > start && token.line > previous.line) {
      const continues = previous.kind === "punctuation" && !["}", ")", "]"].includes(previous.text);
      const isContinued = token.kind === "punctuation" && ["+", ".", "?."].includes(token.text);
      if (!continues && !isContinued) return index;
    }
    if (token.kind !== "punctuation") continue;
    if (OPENERS[token.text] !== undefined) {
      const close = s.match[index] ?? -1;
      if (close < 0) return index;
      index = close;
      continue;
    }
    if ([",", ";", ")", "}", "]"].includes(token.text)) return index;
  }
  return s.tokens.length;
}

/** Index after the member that starts at `start` inside a type body closing at `close`. */
function skipMember(s: Scan, start: number, close: number): number {
  let angles = 0;
  for (let index = start; index < close; index++) {
    const token = s.tokens[index] as Token;
    if (token.kind !== "punctuation") continue;
    if (token.text === "{" && angles === 0 && index > start) {
      return (s.match[index] ?? close) + 1;
    }
    if (OPENERS[token.text] !== undefined && (s.match[index] ?? -1) > index) {
      index = s.match[index] as number;
      continue;
    }
    if (token.text === "<") angles++;
    else if (countClosedAngles(token) > 0) angles = Math.max(0, angles - countClosedAngles(token));
    else if ((token.text === ";" || token.text === ",") && angles === 0) return index + 1;
  }
  return close;
}

/** End of a member's type: `;` or `,` at depth zero, the closing brace, or a new line starting the next member. */
function findTypeEnd(s: Scan, start: number, close: number): number {
  let angles = 0;
  for (let index = start; index < close; index++) {
    const token = s.tokens[index] as Token;
    const previous = s.tokens[index - 1] as Token;
    if (index > start && token.line > previous.line && angles === 0 && isMemberStart(s, index)) {
      const continues =
        previous.kind === "punctuation" && ["|", "&", "<", ",", ":", "=>"].includes(previous.text);
      if (!continues) return index;
    }
    if (token.kind !== "punctuation") continue;
    if (OPENERS[token.text] !== undefined && (s.match[index] ?? -1) > index) {
      index = s.match[index] as number;
      continue;
    }
    if (token.text === "<") angles++;
    else if (countClosedAngles(token) > 0) angles = Math.max(0, angles - countClosedAngles(token));
    else if ((token.text === ";" || token.text === ",") && angles === 0) return index;
  }
  return close;
}

function isMemberStart(s: Scan, index: number): boolean {
  let cursor = index;
  while (MEMBER_MODIFIERS.has(s.tokens[cursor]?.text ?? "")) cursor++;
  const name = s.tokens[cursor];
  if (name?.kind !== "identifier" && name?.kind !== "string") return false;
  const next = s.tokens[cursor + 1];
  return (
    isPunctuation(next, ":") ||
    isPunctuation(next, "?") ||
    isPunctuation(next, "!") ||
    isPunctuation(next, "(")
  );
}

function readMembers(s: Scan, open: number): Map<string, TypeMember> {
  const close = s.match[open] ?? -1;
  const members = new Map<string, TypeMember>();
  let index = open + 1;
  while (index < close && index >= 0) {
    while (MEMBER_MODIFIERS.has(s.tokens[index]?.text ?? "")) index++;
    const name = s.tokens[index];
    let cursor = index + 1;
    const isOptional = isPunctuation(s.tokens[cursor], "?");
    if (isOptional || isPunctuation(s.tokens[cursor], "!")) cursor++;
    const isProperty =
      (name?.kind === "identifier" || name?.kind === "string") && isPunctuation(s.tokens[cursor], ":");
    if (!isProperty) {
      index = skipMember(s, index, close);
      continue;
    }
    const end = findTypeEnd(s, cursor + 1, close);
    const shape = readTypeShape(s.tokens.slice(cursor + 1, end));
    const member: TypeMember = {
      isOptional: isOptional || shape.isUndefinable,
      isNullable: shape.isNullable,
      valueTypes: shape.valueTypes,
      line: (name as Token).line,
    };
    if (shape.typeName !== undefined) member.typeName = shape.typeName;
    members.set((name as Token).text, member);
    index = isPunctuation(s.tokens[end], ";") || isPunctuation(s.tokens[end], ",") ? end + 1 : end;
  }
  return members;
}

/** A part of an intersection: the members of an inline `{ ... }` or the name of another type. */
type IntersectionPart = Map<string, TypeMember> | string;

/** `A & B & { ... }` starting at `start`: its parts, or `undefined` when the type is anything else. */
function readIntersection(s: Scan, start: number): IntersectionPart[] | undefined {
  const parts: IntersectionPart[] = [];
  let cursor = start;
  for (;;) {
    const token = s.tokens[cursor];
    if (isPunctuation(token, "{") && (s.match[cursor] ?? -1) > cursor) {
      parts.push(readMembers(s, cursor));
      cursor = (s.match[cursor] as number) + 1;
    } else if (token?.kind === "identifier") {
      parts.push(token.text);
      cursor++;
    } else return undefined;
    if (!isPunctuation(s.tokens[cursor], "&")) break;
    cursor++;
  }
  return parts.length > 1 && isAliasEnd(s, cursor) ? parts : undefined;
}

/** Whether a type alias ends before `index`: a `;`, or a new line that does not go on with `|` or `&`. */
function isAliasEnd(s: Scan, index: number): boolean {
  const next = s.tokens[index];
  if (next === undefined || isPunctuation(next, ";") || isPunctuation(next, "}")) return true;
  if (isPunctuation(next, "|") || isPunctuation(next, "&")) return false;
  return next.line > (s.tokens[index - 1] as Token).line;
}

/** Merges the parts of every intersection into one member map; a part naming an unknown type adds nothing. */
function resolveIntersections(
  types: Map<string, Map<string, TypeMember>>,
  intersections: Map<string, IntersectionPart[]>,
): void {
  const resolve = (name: string, visiting: Set<string>): Map<string, TypeMember> | undefined => {
    const parts = intersections.get(name);
    if (parts === undefined || visiting.has(name)) return types.get(name);
    visiting.add(name);
    const members = new Map<string, TypeMember>();
    for (const part of parts) {
      for (const [key, member] of typeof part === "string" ? (resolve(part, visiting) ?? []) : part) {
        members.set(key, member);
      }
    }
    intersections.delete(name);
    types.set(name, members);
    return members;
  };
  for (const name of [...intersections.keys()]) resolve(name, new Set());
}

/**
 * `interface X ... {`, `class X ... {`, `type X = {`: the members by type name. `type X = A & { ... }`
 * (how a generated client writes an allOf) gets the members of every part.
 */
export function readTypes(s: Scan): Map<string, Map<string, TypeMember>> {
  const types = new Map<string, Map<string, TypeMember>>();
  const intersections = new Map<string, IntersectionPart[]>();
  for (let index = 0; index < s.tokens.length; index++) {
    const keyword = s.tokens[index] as Token;
    const name = s.tokens[index + 1];
    if (keyword.kind !== "identifier" || name?.kind !== "identifier") continue;
    let open = -1;
    if (keyword.text === "type") {
      let cursor = index + 2;
      if (isPunctuation(s.tokens[cursor], "<")) cursor = findGenericEnd(s.tokens, cursor) + 1;
      if (!isPunctuation(s.tokens[cursor], "=")) continue;
      const parts = readIntersection(s, cursor + 1);
      if (parts !== undefined && !types.has(name.text)) intersections.set(name.text, parts);
      else if (isPunctuation(s.tokens[cursor + 1], "{")) {
        // `{ ... } | null` and `{ ... }[]` are not the object type they start with.
        const close = s.match[cursor + 1] ?? -1;
        if (close >= 0 && isAliasEnd(s, close + 1)) open = cursor + 1;
      }
    } else if (keyword.text === "interface" || keyword.text === "class") {
      for (let cursor = index + 2; cursor < s.tokens.length; cursor++) {
        const token = s.tokens[cursor] as Token;
        if (isPunctuation(token, "{")) {
          open = cursor;
          break;
        }
        if (isPunctuation(token, ";") || isPunctuation(token, "}")) break;
      }
    }
    if (open < 0 || (s.match[open] ?? -1) < 0 || types.has(name.text)) continue;
    types.set(name.text, readMembers(s, open));
  }
  resolveIntersections(types, intersections);
  return types;
}

/** `enum Name` and `type Name = "a" | "b" | 1`: the names of the types whose values are literals. */
export function readLiteralTypes(s: Scan): Set<string> {
  const { tokens } = s;
  const names = new Set<string>();
  const isLiteral = (token: Token | undefined) =>
    (token?.kind === "string" && token.isInterpolated !== true) || token?.kind === "number";
  for (let index = 0; index < tokens.length - 2; index++) {
    const keyword = tokens[index] as Token;
    const name = tokens[index + 1] as Token;
    if (keyword.kind !== "identifier" || name.kind !== "identifier") continue;
    if (keyword.text === "enum" && isPunctuation(tokens[index + 2], "{")) names.add(name.text);
    if (keyword.text !== "type" || !isPunctuation(tokens[index + 2], "=")) continue;
    let cursor = index + 3;
    if (isPunctuation(tokens[cursor], "|")) cursor++;
    while (isLiteral(tokens[cursor]) && isPunctuation(tokens[cursor + 1], "|")) cursor += 2;
    const last = tokens[cursor];
    const next = tokens[cursor + 1];
    // The union ends the alias: nothing joins it on the same line, and no operator continues it on the next.
    const isEnd =
      next === undefined ||
      isPunctuation(next, ";") ||
      (next.kind !== "punctuation" && next.line > (last?.line ?? 0));
    if (isLiteral(last) && isEnd) names.add(name.text);
  }
  return names;
}

/** The names of the types a source declares: `type`, `interface`, `class` and `enum`, once per declaration. */
export function readDeclaredTypeNames(s: Scan): string[] {
  const names: string[] = [];
  s.tokens.forEach((keyword, index) => {
    const name = s.tokens[index + 1];
    if (keyword.kind !== "identifier" || name?.kind !== "identifier") return;
    const next = s.tokens[index + 2];
    const isAlias = keyword.text === "type" && (isPunctuation(next, "=") || isPunctuation(next, "<"));
    if (isAlias || ["interface", "class", "enum"].includes(keyword.text)) names.push(name.text);
  });
  return names;
}

/** The names a source declares for other files: its types, and the variables outside every function. */
export function readDeclaredNames(s: Scan): Set<string> {
  const names = new Set(readDeclaredTypeNames(s));
  s.tokens.forEach((token, index) => {
    const keyword = s.tokens[index - 1];
    const isVariable = keyword?.kind === "identifier" && ["const", "let", "var"].includes(keyword.text);
    if (token.kind === "identifier" && isVariable && s.block[index] === -1) names.add(token.text);
  });
  return names;
}

/** Tokens a list of type parameters may take before the reader gives up looking for its end. */
const MAX_TYPE_PARAMETER_TOKENS = 200;

/**
 * The names of the type parameters of a source: `<T extends Pet, K>` of a function, a method or an arrow, and of a
 * `type`, `interface` or `class`.
 */
export function readTypeParameters(s: Scan): Set<string> {
  const { tokens, match } = s;
  const names = new Set<string>();
  tokens.forEach((token, open) => {
    if (!isPunctuation(token, "<")) return;
    const list = tokens.slice(open, open + MAX_TYPE_PARAMETER_TOKENS);
    const end = open + findGenericEnd(list, 0);
    const keyword = tokens[open - 2];
    const isType = keyword?.kind === "identifier" && ["type", "interface", "class"].includes(keyword.text);
    const after = tokens[(match[end + 1] ?? -1) + 1];
    const isFunction =
      isPunctuation(tokens[end + 1], "(") && [":", "{", "=>"].some((text) => isPunctuation(after, text));
    if (!isType && !isFunction) return;
    let depth = 0;
    for (let index = open; index < end; index++) {
      const name = tokens[index + 1];
      if (isPunctuation(tokens[index], "<")) depth++;
      depth -= countClosedAngles(tokens[index]);
      const isStart = index === open || isPunctuation(tokens[index], ",");
      if (depth === 1 && isStart && name?.kind === "identifier") names.add(name.text);
    }
  });
  return names;
}

/**
 * Reads a generated TypeScript client (NSwag, swaggie, orval, axios or fetch style, openapi-typescript
 * `paths`). Every path literal becomes an operation; one whose method cannot be read gets `*`, so a
 * reader miss counts as "called", never as "not called". Template holes read as path parameters,
 * nested template literals included. A URL string no operation was read from lands in `unreadUrls`. In a client the
 * scanner may have lost its way in, no function and no type is trusted: every operation counts as called.
 */
export function readTypescriptClient(text: string): ClientModel {
  const { s: written, doubtLine } = scanSource(text);
  const s = markConstantHoles(written);
  const read = readOperations(s);
  if (doubtLine !== undefined) {
    return {
      operations: read.operations.map(({ method, path, line }) => ({ method, path, line })),
      unreadUrls: findUnreadUrls(s, read.read),
      types: new Map(),
      literalTypes: new Set(),
      typeValues: new Map(),
      referencedFunctions: new Set(),
      wrappers: new Map(),
    };
  }
  const referencedFunctions = findReferencedFunctions(s, read);
  const literalTypes = readLiteralTypes(s);
  return {
    operations: read.operations,
    unreadUrls: findUnreadUrls(s, read.read),
    types: readTypes(s),
    literalTypes,
    typeValues: readTypeValues(s, {
      declared: readDeclaredTypeNames(s),
      literalTypes,
      typeParameters: readTypeParameters(s),
    }),
    referencedFunctions,
    wrappers: findWrappers(s, referencedFunctions),
  };
}

const WORD = /(?<![\w$\u00c0-\uffff])[A-Za-z_$\u00c0-\uffff][\w$\u00c0-\uffff]*/g;
/** Characters that JSX or code between two stray quotes always holds, and a plain text or key does not. */
const CODE_IN_STRING = /[<>{}()]/;

/**
 * Whether the tokenizer read the string as what it is. It knows no JSX, so an apostrophe of JSX text opens a
 * "string" that swallows the code after it; such a string is unterminated or holds brackets.
 */
export function isPlainString(token: Token): boolean {
  return (
    token.kind === "string" &&
    token.isInterpolated !== true &&
    token.isUnterminated !== true &&
    !CODE_IN_STRING.test(token.text)
  );
}

/** An opening tag and the JSX text after it, up to the end: `<Text style={a}>see `. */
const JSX_TEXT_BEFORE = /<[A-Za-z](?:[^\n]*[^/=\s])?>[^<>]*$/;

/**
 * Whether a `//` or `/*` at `start` can open a comment. The `//` of a URL in JSX text (`https://...`) or between an
 * opening tag and a closing one (`<Text>a // b</Text>`) cannot, and neither can the `/*` of `image/*`.
 */
export function isCommentStart(text: string, start: number): boolean {
  const previous = text[start - 1] ?? "";
  if (previous === ":") return false;
  if (text[start + 1] === "*") return !/[\w*]/.test(previous);
  const lineEnd = text.indexOf("\n", start);
  if (!text.slice(start, lineEnd < 0 ? text.length : lineEnd).includes("</")) return true;
  return !JSX_TEXT_BEFORE.test(text.slice(text.lastIndexOf("\n", start) + 1, start));
}

/**
 * Words that occur in the source more often than the tokenizer read them as an identifier or in a plain string:
 * inside a template hole, a regular expression, or after a quote or `/` of JSX text the tokenizer took for one.
 */
export function readHiddenWords(text: string): Set<string> {
  let code = "";
  let offset = 0;
  const tokens = tokenize(text, "typescript", (start, end) => {
    if (!isCommentStart(text, start)) return;
    code += `${text.slice(offset, start)} `;
    offset = end;
  });
  code += text.slice(offset);
  const unread = new Map<string, number>();
  const count = (word: string, by: number) => unread.set(word, (unread.get(word) ?? 0) + by);
  for (const [word] of code.matchAll(WORD)) count(word, 1);
  for (const token of tokens) {
    if (token.kind === "identifier") count(token.text, -1);
    else if (isPlainString(token)) for (const [word] of token.text.matchAll(WORD)) count(word, -1);
  }
  return new Set([...unread].flatMap(([word, occurrences]) => (occurrences > 0 ? [word] : [])));
}

/** Characters of a string that may be JSX text between two quotes, with code in it. */
const TAG_IN_STRING = /[<>{}]/;

/**
 * Words that occur in the source more often than the tokenizer read them, template literals with their holes included:
 * words of a regular expression or of a string that may hold JSX. `holes` are the scans of every template hole.
 */
export function readUnreadWords(text: string): { words: Set<string>; holes: Scan[] } {
  const unread = new Map<string, number>();
  const count = (word: string, by: number) => unread.set(word, (unread.get(word) ?? 0) + by);
  const holes: Scan[] = [];
  let code = "";
  let offset = 0;
  const visit = (tokens: Token[]) => {
    for (const token of tokens) {
      if (token.kind === "identifier") count(token.text, -1);
      else if (token.kind === "string" && (token.holes !== undefined || !TAG_IN_STRING.test(token.text))) {
        for (const [word] of token.text.matchAll(WORD)) count(word, -1);
      }
      for (const hole of token.holes ?? []) {
        const s = scan(hole);
        holes.push(s);
        visit(s.tokens);
      }
    }
  };
  const tokens = tokenize(text, "typescript", (start, end) => {
    code += `${text.slice(offset, start)} `;
    offset = end;
  });
  code += text.slice(offset);
  for (const [word] of code.matchAll(WORD)) count(word, 1);
  visit(tokens);
  return { words: new Set([...unread].flatMap(([word, times]) => (times > 0 ? [word] : []))), holes };
}

/**
 * The strings by which a source may reach a member, with their token index: `api["createPet"]`, and every string that
 * is a name where a member is called by a computed key (`api[operation](body)`).
 */
export function findNamedMembers(s: Scan): Map<string, number> {
  /** Whether the `[` at `open` reads a member of the value before it; elsewhere it opens an array. */
  const isAccess = (open: number) => {
    const before = s.tokens[open - 1];
    if (before?.kind === "punctuation") return [")", "]", "?.", "!"].includes(before.text);
    return before?.kind === "identifier" && !["return", "of", "in", "case", "await"].includes(before.text);
  };
  const hasComputedCall = s.tokens.some(
    (token, index) =>
      isPunctuation(token, "]") &&
      isPunctuation(s.tokens[index + 1], "(") &&
      s.tokens[index - 1]?.kind !== "string" &&
      isAccess(s.match[index] ?? 0),
  );
  const names = new Map<string, number>();
  s.tokens.forEach((token, index) => {
    if (!isPlainString(token) || !/^[A-Za-z_$][\w$]*$/.test(token.text) || names.has(token.text)) return;
    const isMember =
      isPunctuation(s.tokens[index - 1], "[") &&
      isPunctuation(s.tokens[index + 1], "]") &&
      isAccess(index - 1);
    if (isMember || hasComputedCall) names.set(token.text, index);
  });
  return names;
}

/**
 * Every identifier in a TypeScript source, for finding which client functions it references, and the members it
 * names by a string. Words the tokenizer did not read as code count too: a reader miss must read as "called".
 */
export function readIdentifiers(text: string): Set<string> {
  const identifiers = readHiddenWords(text);
  const s = scan(text);
  for (const token of s.tokens) if (token.kind === "identifier") identifiers.add(token.text);
  for (const name of findNamedMembers(s).keys()) identifiers.add(name);
  return identifiers;
}
