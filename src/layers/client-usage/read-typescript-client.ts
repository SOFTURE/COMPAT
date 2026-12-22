import { type Token, tokenize } from "../persisted-enums/tokenize.js";
import { createLineLocator } from "../text.js";
import {
  CONTROL_WORDS,
  type Declaration,
  findBodyEnd,
  findBoundName,
  findDeclaration,
  findExpressionEnd,
  findListEnd,
  isClassBody,
  MEMBER_MODIFIERS,
  type ObjectMember,
  OPENERS,
  readCalleeName,
  skipGenericBackwards,
} from "./declarations.js";
import { findNamedObject, findObjectUses, type ObjectName } from "./object-uses.js";
import {
  ANY_PREFIX,
  CONSTANT_HOLE,
  HTTP_METHODS,
  type HttpMethod,
  LEADING_BASE,
  normalizePath,
  readPath,
} from "./paths.js";
import {
  createPathGuesser,
  findExpression,
  findPathTexts,
  type HiddenPath,
  JOINS,
  readRests,
} from "./possible-paths.js";
import { type RequestBody, readRequestBody } from "./request-body.js";
import {
  type Container,
  countClosedAngles,
  findGenericEnd,
  isPunctuation,
  readTypeShape,
  type Scan,
} from "./type-shape.js";
import { findAliasEnd, readTypeValues, type TypeValue } from "./type-values.js";

/** One HTTP call a generated client can make. `method` is `*` when no method could be read for the path. */
export type ClientOperation = {
  method: HttpMethod | "*";
  /** Normalized path: no query, parameters as `{}`. */
  path: string;
  /** The path with every hole that no parameter fills as `CONSTANT_HOLE`; missing when it has none. */
  pathPattern?: string;
  line: number;
  /** The client function that makes the call, when every caller of it has to write that name. */
  functionName?: string;
  /** For a function that is a member of an object, the object that may be handed on whole. */
  member?: ObjectMember;
  /** The parameter sent as the request body, when the body could be read as one. */
  body?: RequestBody;
  /**
   * The function only returns the path (`getListPetsUrl`), and the requests of the client that use it are operations
   * of their own. It stands for a request of unknown method where the client's own code names it.
   */
  isPathOnly?: true;
  /**
   * The request does not show this path plainly (see `createPathGuesser`), so the operation keeps the class of a finding
   * and proves nothing.
   */
  isPossible?: true;
};

export type TypeMember = {
  isOptional: boolean;
  isNullable: boolean;
  /** The named type of the member, without the arrays and maps around it (`Foo[]`, `Record<string, Foo>` → `Foo`). */
  typeName?: string;
  /** The arrays and maps around `typeName`, outermost first; missing when there is none. */
  containers?: Container[];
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
   * By client function, the objects that hold it under its own name (`petApi = { createPet }`, `return { createPet }`),
   * each as the names that lead to it. The client's own code writes the name of the function too, unless it hands the
   * object on (see `findObjectUses`).
   */
  namedObjects: Map<string, ObjectName[][]>;
  /** Objects with client functions that other code of the generated client names, and the keys on the way to them. */
  referencedObjects: Set<string>;
  /**
   * By client function, the functions of the generated client that call it, directly or through each other
   * (`useCreatePet` around `createPet`). `ANY_CALLER` stands for a use outside every function, such as an alias.
   */
  wrappers: Map<string, Set<string>>;
};

/** A use of a client function that no named function of the generated client holds. */
export const ANY_CALLER = "*";

const DECLARES_VARIABLE = new Set(["const", "let", "var"]);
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
  const joined = readJoinedPath(s, start);
  if (joined !== undefined) return joined;
  return readOperands(s, start + 1, { path: readPathText(first) ?? "", alternatives: readHolePaths(first) });
}

/** `["/pets", id, "tags"].join("/")` with its first item at `start`; `undefined` for any other array. */
function readJoinedPath(s: Scan, start: number): JoinedPath | undefined {
  const close = isPunctuation(s.tokens[start - 1], "[") ? (s.match[start - 1] ?? -1) : -1;
  const isJoin =
    close > start &&
    isPunctuation(s.tokens[close + 1], ".") &&
    s.tokens[close + 2]?.text === "join" &&
    isPunctuation(s.tokens[close + 3], "(") &&
    s.tokens[close + 4]?.text === "/" &&
    isPunctuation(s.tokens[close + 5], ")");
  if (!isJoin) return undefined;
  const parts: string[] = [];
  for (let from = start; from < close; ) {
    const end = findListEnd(s, from, close);
    const item = s.tokens[from] as Token;
    const isText = item.kind === "string" && end === from + 1;
    const isParameter = () => isParameterHole(s, start, s.tokens.slice(from, end));
    parts.push(isText ? item.text : isParameter() ? "{}" : CONSTANT_HOLE);
    from = end + 1;
  }
  const path = readPath(parts.join("/"));
  return path === undefined
    ? undefined
    : readOperands(s, close + 6, { path, alternatives: readHolePaths(s.tokens[start] as Token) });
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
      // The members of a class declare nothing for each other.
      const around = s.block[cursor] ?? -1;
      if (around >= 0 && isClassBody(s, around)) cursor = around;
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

/**
 * The method of `method: "POST"`, `method = "POST"` or `request("post", ...)` between two brackets; `*` when these
 * are several, so that the request may use any of them.
 */
function findMethodInBlock(s: Scan, open: number): HttpMethod | "*" | undefined {
  const close = open < 0 ? s.tokens.length : (s.match[open] ?? -1);
  const methods = new Set<HttpMethod>();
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
    const isFirstArgument = isPunctuation(previous, "(") && readCalleeName(s, index - 1) === "request";
    if (isKeyed || isFirstArgument) methods.add(method);
  }
  const [method, ...others] = methods;
  return others.length > 0 ? "*" : method;
}

/** Whether the request whose arguments open at `call` takes nothing that may name a method: `fetch("/pets")`. */
function hasNoOptions(s: Scan, call: number): boolean {
  const name = readCalleeName(s, call);
  if (name === undefined || !REQUEST_NAME.test(name)) return false;
  const close = s.match[call] ?? -1;
  return close >= 0 && findListEnd(s, call + 1, close) >= close - 1;
}

/** Whether the block holds more than one path; the operands of `"/pets/" + id + "/tags"` are one. */
function hasSeveralPaths(s: Scan, open: number): boolean {
  const close = s.match[open] ?? -1;
  let isFound = false;
  for (let index = open + 1; index < close; index++) {
    if (!isPathLiteral(s.tokens[index])) continue;
    if (isFound) return true;
    isFound = true;
    index = readConcatenatedPath(s, index).end - 1;
  }
  return false;
}

function isPathLiteral(token: Token | undefined): boolean {
  return readPathText(token) !== undefined;
}

/** The path a string token holds, without the host or the template holes in front, or `undefined` when it is not a path. */
function readPathText(token: Token | undefined): string | undefined {
  return token?.kind === "string" ? readPath(token.text) : undefined;
}

/**
 * The method for a path literal from the code around it: the call it is an argument of
 * (`fetch("/x", { method })`), then its own block, then the block enclosing that one. A block with another path in it
 * may name the method of that one.
 */
function readBlockMethod(s: Scan, pathIndex: number): HttpMethod | "*" | undefined {
  let block = s.block[pathIndex] ?? -1;
  const call = s.paren[pathIndex] ?? -1;
  if (call > block) {
    const argument = findMethodInBlock(s, call);
    if (argument !== undefined) return argument;
    if (hasNoOptions(s, call)) return undefined;
  }
  for (let level = 0; level < 2 && block >= 0; level++) {
    if (hasSeveralPaths(s, block)) return undefined;
    const method = findMethodInBlock(s, block);
    if (method !== undefined) return method;
    block = s.block[block] ?? -1;
  }
  return undefined;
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
  unreadUrls: UnreadUrl[];
  /** Whether one of them stands in a request of its own, not in a function that gets its path. */
  isIncomplete: boolean;
  /** Indexes of the name tokens of the functions the operations were read from. */
  declared: Set<number>;
  /** These functions: inside one its name is a parameter (`createPet = (createPet: CreatePet) => ...`) or a recursion. */
  functions: Map<number, Declaration>;
};

function readOperations(s: Scan): OperationRead {
  const operations: ClientOperation[] = [];
  const returned: ReturnedPath[] = [];
  const read = new Set<number>();
  const declared = new Set<number>();
  const functions = new Map<number, Declaration>();
  /** Strings with a path of holes only: `/${id}` behind a base that stands elsewhere. */
  const bare: number[] = [];
  // Literals inside a concatenation already read are not operations of their own.
  let consumedUntil = 0;
  for (let index = 0; index < s.tokens.length; index++) {
    const token = s.tokens[index] as Token;
    if (index < consumedUntil || token.kind !== "string" || isBaseUrl(s, index)) continue;
    const joined =
      isPathLiteral(token) || isRootPath(s, index)
        ? readConcatenatedPath(s, index)
        : (readJoinedPath(s, index) ?? {
            path: undefined,
            alternatives: readHolePaths(token),
            end: index + 1,
          });
    const written = joined.path === undefined ? joined.alternatives : [joined.path, ...joined.alternatives];
    const [path, ...others] = new Set(written.map(normalizePath));
    if (path === undefined) continue;
    if ([path, ...others].some((item) => /^(?:\/\{=?\})+$/.test(item))) bare.push(index);
    consumedUntil = joined.end;
    for (let part = index; part < joined.end; part++) read.add(part);
    const keyed = readPathsKeyMethods(s, index);
    if (keyed !== undefined) {
      const methods: (HttpMethod | "*")[] = keyed.length > 0 ? keyed : ["*"];
      for (const method of methods) operations.push({ method, path, line: token.line });
      continue;
    }
    const declaration = findDeclaration(s, index);
    if (declaration !== undefined) {
      declared.add(declaration.nameIndex);
      functions.set(declaration.nameIndex, declaration);
    }
    const role = declaration === undefined ? undefined : readPathRole(s, index, declaration);
    if (declaration === undefined || role === undefined) {
      const request = readRequest(s, index, declaration);
      for (const item of [path, ...others]) operations.push({ ...request, path: item });
    } else
      for (const item of [path, ...others])
        returned.push({ path: item, line: token.line, declaration, role });
  }
  operations.push(...readReturnedPaths(s, returned, { operations, declared, functions }));
  const unread = addPossibleOperations(s, { operations, read, declared, functions, bare });
  s.tokens.forEach(({ kind, text }, index) => {
    // A key of the openapi-typescript `paths`.
    const isKey = isPunctuation(s.tokens[index + 1], ":") && isPunctuation(s.tokens[index + 2], "{");
    if (kind === "string" && isKey && text.startsWith("/") && !read.has(index)) unread.set(index, false);
  });
  operations.sort((a, b) => a.line - b.line);
  const unreadUrls = [...unread.keys()]
    .sort((a, b) => a - b)
    .map((index) => {
      const { text, line } = s.tokens[index] as Token;
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a hole is written as in the text of the token.
      return { text: text.replaceAll(CONSTANT_HOLE, "${}"), line };
    });
  const isIncomplete = [...unread.values()].includes(false);
  return { operations: operations.map(toPlainPath), read, unreadUrls, isIncomplete, declared, functions };
}

/** A call and the argument that may be its URL; `isHelper` for one that hands it to another call. */
type UrlCall = { open: number; start: number; end: number; isHelper: boolean };

/** Names of an HTTP client that is called itself: `api("pets")`, `httpClient(url)`. */
const CLIENT_NAME = /(?:^api|^http|client)$/i;

/** The first argument of the call at `open`, or the second of `request("GET", url)`; `undefined` for a call without one. */
function readUrlArgument(s: Scan, open: number): { start: number; end: number } | undefined {
  const close = s.match[open] ?? -1;
  if (close <= open + 1) return undefined;
  const start = open + 1;
  const end = findListEnd(s, start, close);
  return end === start + 1 && end < close && toMethod(s.tokens[start]?.text) !== undefined
    ? { start: end + 1, end: findListEnd(s, end + 1, close) }
    : { start, end };
}

/**
 * Calls that request the URL they get, `fetch(`, `api(` and `http.get(`, that hand it to one that does (`send(path)`), or
 * that get a path put together (`send([BASE, "pets"].join("/"))`).
 */
function findUrlCalls(s: Scan, clients: ReadonlySet<string>): UrlCall[] {
  const calls = new Map<string, UrlCall[]>();
  const builds = new Set<number>();
  s.tokens.forEach((token, open) => {
    const name = isPunctuation(token, "(") ? readCalleeName(s, open) : undefined;
    const argument = readUrlArgument(s, open);
    if (name === undefined || CONTROL_WORDS.has(name) || argument === undefined || isStoreCall(s, open))
      return;
    const callee =
      countClosedAngles(s.tokens[open - 1]) > 0 ? skipGenericBackwards(s.tokens, open - 1) : open;
    if (isDeclarationName(s, callee - 1)) return;
    if (CLIENT_NAME.test(name)) builds.add(open);
    if (name === "URL" || (name === "join" ? isJoin(s, open - 1) : JOINS.test(name)))
      builds.add(s.paren[open] ?? -1);
    const isRequest = REQUEST_NAME.test(name) || clients.has(name) || toMethod(name) !== undefined;
    const known = calls.get(name) ?? [];
    known.push({ open, ...argument, isHelper: !isRequest });
    calls.set(name, known);
  });
  const found = new Set(
    [...calls.values()].flat().filter(({ open, isHelper }) => !isHelper || builds.has(open)),
  );
  // A set goes on with what is added to it, so the calls of a helper of a helper are found too.
  for (const { open, start, end } of found) {
    if (!isParameterHole(s, start, s.tokens.slice(start, end))) continue;
    const helper = findDeclaration(s, open)?.name;
    for (const call of calls.get(helper ?? "") ?? []) found.add(call);
    calls.delete(helper ?? "");
  }
  return [...found];
}

/** Things with a `get` or a `delete` that request nothing: `queryCache.get(key)`, `url.searchParams.delete("page")`. */
const STORE_NAME = /(?:cache|storage|store|map|params|headers|cookies|registry)$/i;

const isStoreCall = (s: Scan, open: number) =>
  isPunctuation(s.tokens[open - 2], ".") &&
  // `cookies().get("session")`
  STORE_NAME.test(readCalleeName(s, s.match[open - 3] ?? -1) ?? s.tokens[open - 3]?.text ?? "");

/** Methods whose slashes are only looked for or cleaned up: `path.startsWith("/")`, `url.replace(/\/+/g, "/")`. */
const SEARCHES = /^(?:startsWith|endsWith|includes|indexOf|lastIndexOf|split|replace|replaceAll)$/;

/** Whether the string holds slashes, a scheme at most in front, and is an argument of one of `SEARCHES`. */
const isSearched = (s: Scan, index: number) =>
  /^[\w+.:$-]*\/+$/.test((s.tokens[index] as Token).text) &&
  SEARCHES.test(readCalleeName(s, s.paren[index] ?? -1) ?? "");

/**
 * Strings with a `/` that no operation was read from although they stand where a request URL does: assigned to a URL
 * variable or key (`const url = ...`, `url: ...`), or passed to a request (`axios.get("api/pets")`).
 */
function findUnreadStrings(s: Scan, read: ReadonlySet<number>, calls: readonly UrlCall[]): Set<number> {
  const found = new Set<number>();
  const add = (index: number) => {
    const token = s.tokens[index] as Token;
    if (token.kind === "string" && token.text.includes("/") && !read.has(index) && !isSearched(s, index))
      found.add(index);
  };
  for (const { open, start, end, isHelper } of calls) {
    if (isHelper) continue;
    for (const index of findRequestStrings(s, open)) add(index);
    for (let index = start; index < end; index++) if (isJoin(s, index)) add(index + 2);
  }
  let assignedUntil = 0;
  s.tokens.forEach((token, index) => {
    if (index < assignedUntil || token.kind !== "identifier" || !URL_NAME.test(token.text)) return;
    const operator = s.tokens[index + 1];
    const isAssigned = isPunctuation(operator, "=") && !isPunctuation(s.tokens[index + 2], "=");
    if (!isAssigned && !isPunctuation(operator, ":")) return;
    assignedUntil = findExpressionEnd(s, index + 2);
    for (let value = index + 2; value < assignedUntil; value++) add(value);
  });
  return found;
}

/** `join("/")` at `index`. */
const isJoin = (s: Scan, index: number) =>
  s.tokens[index]?.text === "join" &&
  isPunctuation(s.tokens[index + 1], "(") &&
  s.tokens[index + 2]?.text === "/";

/** Names of a whole request, which was read where the file makes it. */
const CONFIG_NAME = /(?:config|options|opts|original|request|req)$/i;

/** Whether a string between the brackets that open at `open` was read as a path. */
const holdsRead = (s: Scan, open: number, read: ReadonlySet<number>) =>
  s.tokens.slice(open, s.match[open]).some((_, at) => read.has(open + at));

/** Functions of RTK Query that take the paths of requests from whoever sets up the endpoints. */
const SETS_UP_REQUESTS = /^(?:fetchBaseQuery|createApi|injectEndpoints)$/;

/**
 * Adds an operation that `isPossible` for every path that a request may ask for without showing it: first the paths
 * that the request itself reaches (see `createPathGuesser`). A request that reaches none is open: it may ask for every
 * text of the file that is no request of its own (`super("pets")`, `crud("pets")`, `useSWR("pets", fetcher)`). Gives the
 * strings of requests for which the file holds no path at all, each with whether a caller of the function around it
 * writes the path.
 */
function addPossibleOperations(
  s: Scan,
  {
    operations,
    read,
    declared,
    functions,
    bare,
  }: Omit<OperationRead, "unreadUrls" | "isIncomplete"> & { bare: number[] },
): Map<number, boolean> {
  const clients = findHttpClients(s);
  const calls = findUrlCalls(s, clients);
  const guess = createPathGuesser({
    s,
    isParameter: (index, expression) => isParameterHole(s, index, expression),
    read,
  });
  const getKey = ({ method, path, functionName }: ClientOperation) =>
    JSON.stringify([method, path, functionName]);
  const seen = new Set(operations.filter(({ isPathOnly }) => !isPathOnly).map(getKey));
  const add = (index: number, paths: readonly string[], method?: ClientOperation["method"]) => {
    if (paths.length === 0) return;
    const declaration = findDeclaration(s, index);
    const { body: _, ...request } = readRequest(s, index, declaration);
    for (const path of paths) {
      const operation: ClientOperation = { ...request, path, isPossible: true, ...(method && { method }) };
      const key = getKey(operation);
      if (seen.has(key)) continue;
      seen.add(key);
      operations.push(operation);
    }
    if (declaration === undefined) return;
    declared.add(declaration.nameIndex);
    functions.set(declaration.nameIndex, declaration);
  };
  const toPaths = (written: readonly string[]) => written.map((path) => normalizePath(`/${path}`));

  /** What open requests may add to a text, by method: `ofNames` only to one that has a name, which code may go on with. */
  const open = new Map<string, { method: ClientOperation["method"]; rest: string; ofNames: boolean }>();
  const addRest = (method: ClientOperation["method"], rest: string, ofNames = false) => {
    const key = `${method} ${rest}`;
    if (open.get(key)?.ofNames !== false) open.set(key, { method, rest, ofNames });
  };
  const addOpen = (index: number, { rests, isImported, handedIn }: HiddenPath) => {
    const { method } = readRequest(s, index, findDeclaration(s, index));
    if (isImported) add(index, [`${ANY_PREFIX}/${CONSTANT_HOLE}${rests[0] ?? ""}`], method);
    for (const rest of rests) addRest(method, rest);
    if (handedIn !== undefined) addRest(method, "/{}", true);
  };
  const isSetUp = s.tokens.some(
    ({ kind, text }, index) =>
      kind === "identifier" && SETS_UP_REQUESTS.test(text) && isPunctuation(s.tokens[index + 1], "("),
  );
  if (isSetUp) {
    addRest("*", "");
    addRest("*", "/{}", true);
  }
  const follow = createCallerReader(s, { guess, read, clients });
  for (const call of calls) {
    const { start, end, isHelper } = call;
    if (isPunctuation(s.tokens[start], "{")) continue;
    const callee = s.tokens[call.open - 1] as Token;
    // `api("pets")` asks for the text as it is.
    const { paths, hides } = guess(start, end, { isHelper: isHelper && !CLIENT_NAME.test(callee.text) });
    add(start, toPaths(paths), isHelper ? "*" : undefined);
    // `api(error.config)` sends a request again, and `.then((request) => request(axios))` calls what it gets.
    const isRepeated =
      CONFIG_NAME.test(s.tokens[end - 1]?.text ?? "") || isParameterHole(s, call.open, [callee]);
    if (hides === undefined || isHelper || isRepeated || holdsRead(s, call.open, read)) continue;
    if (hides.handedIn === undefined || follow(call.open) !== "shown") addOpen(start, hides);
  }
  const places = new Set(bare);
  s.tokens.forEach((token, index) => {
    if (token.kind !== "identifier") return;
    const isAdded = isPunctuation(s.tokens[index + 1], "+") && isPunctuation(s.tokens[index + 2], "=");
    if (isAdded && s.tokens[index + 3]?.text === "/") places.add(index + 3);
    const isKey = URL_NAME.test(token.text) && isPunctuation(s.tokens[index + 1], ":");
    if (isKey && isPunctuation(s.tokens[(s.block[index] ?? -1) - 1], "(")) places.add(index + 2);
  });
  // `crud = (kind) => ({ get: (id) => ... })` fills `kind` of `/api/${kind}/${id}` with the text of `crud("pets")`.
  const getsText = new Set(
    s.tokens.flatMap((token, index) =>
      token.kind === "string" ? (readCalleeName(s, s.paren[index] ?? 0) ?? []) : [],
    ),
  );
  for (const index of read) {
    const { text, holes = [] } = s.tokens[index] as Token;
    const { member } = (holes.length > 0 && findDeclaration(s, index)) || {};
    if (!member?.containers.some((name) => getsText.has(name))) continue;
    const { method } = readRequest(s, index, undefined);
    for (const rest of readRests(text)) addRest(method, rest);
  }
  const unread = findUnreadStrings(s, read, calls);
  const unreadable = new Map<number, HiddenPath["handedIn"]>();
  for (const index of [...places, ...unread]) {
    const { start, end } = findExpression(s, index);
    const { paths, hides } = guess(start, end);
    add(start, toPaths(paths));
    if (hides === undefined) continue;
    const { handedIn } = hides;
    const callers = handedIn === undefined ? "unknown" : follow(index);
    if (callers !== "shown") addOpen(start, hides);
    const isLost = handedIn === undefined || (callers === "unknown" && !isJoin(s, index - 2));
    if (unread.has(index) && isLost) unreadable.set(index, handedIn);
  }
  const getHandedIn = () => new Map([...unreadable].map(([index, handedIn]) => [index, handedIn === "path"]));
  if (open.size === 0) return getHandedIn();
  const types = findTypeRanges(s);
  const texts = findPathTexts(
    s,
    (index) =>
      isOwnRequest(s, index, { read, calls }) ||
      isStoreCall(s, s.paren[index] ?? 0) ||
      types.some(([from, to]) => index >= from && index <= to),
  );
  for (const { index, path } of texts) {
    const isWhole = isReturned(s, index);
    const hasName = !isWhole && !["(", ","].some((sign) => isPunctuation(s.tokens[index - 1], sign));
    // `query: () => "posts"` is a `GET`.
    for (const { method, rest, ofNames } of open.values())
      if (hasName || !ofNames)
        add(index, toPaths([path + rest]), isSetUp && isWhole && method === "*" ? "get" : method);
  }
  // Of `${path}/${id}` a text with a `/` may be the path; a word may be anything.
  if (texts.some(({ path }) => path.includes("/")))
    for (const [index, handedIn] of unreadable) if (handedIn === "value") unreadable.delete(index);
  return getHandedIn();
}

/** Whether the value at `index` is the whole result of a function. */
const isReturned = (s: Scan, index: number) => ["=>", "return"].includes(s.tokens[index - 1]?.text ?? "");

/** Whether the string at `index` is the URL of a request that shows it: `axios.get("/pets")`, `({ url: "/pets" })`. */
function isOwnRequest(
  s: Scan,
  index: number,
  { read, calls }: { read: ReadonlySet<number>; calls: readonly UrlCall[] },
): boolean {
  const open = s.block[index] ?? -1;
  const isUrl = isPunctuation(s.tokens[index - 1], ":") && URL_NAME.test(s.tokens[index - 2]?.text ?? "");
  if (isUrl && isReturned(s, isPunctuation(s.tokens[open - 1], "(") ? open - 1 : open)) return true;
  if (calls.some(({ start, end, isHelper }) => !isHelper && index >= start && index < end)) return true;
  return read.has(index) && readRequest(s, index, undefined).method !== "*";
}

/**
 * Tells how the callers of the function around a request give it its path: every one in this file (`shown`), somebody
 * whom the file does not show (`handed`), or by a name that the file does not explain (`unknown`).
 */
function createCallerReader(
  s: Scan,
  {
    guess,
    read,
    clients,
  }: { guess: ReturnType<typeof createPathGuesser>; read: ReadonlySet<number>; clients: ReadonlySet<string> },
) {
  const uses = new Map<string, number[]>();
  s.tokens.forEach((token, at) => {
    if (token.kind !== "identifier" || isDeclarationName(s, at) || isExported(s, at)) return;
    const known = uses.get(token.text);
    if (known === undefined) uses.set(token.text, [at]);
    else known.push(at);
  });
  const bound = new Set(
    s.tokens.flatMap(({ text }, at) => (isPunctuation(s.tokens[at + 1], "=") ? [text] : [])),
  );
  return (index: number): "shown" | "handed" | "unknown" => {
    const pending = [findDeclaration(s, index)?.name ?? ""];
    const names = new Set(pending);
    let result: "shown" | "handed" = "shown";
    for (const name of pending) {
      // `get` of `this.http.get` in a method of that name and of `axios.get` is another function.
      const others = (uses.get(name) ?? []).filter(
        (at) => findDeclaration(s, at)?.name !== name && !clients.has(s.tokens[at - 2]?.text ?? ""),
      );
      const isOther = (at: number) => {
        const owner = s.tokens[at - 2]?.text ?? "";
        return isPunctuation(s.tokens[at - 1], ".") && owner !== "this" && !bound.has(owner);
      };
      if (toMethod(name) !== undefined && others.some(isOther)) result = "handed";
      const calls = others.map((at) =>
        isPunctuation(s.tokens[at + 1], "<") ? findGenericEnd(s.tokens, at + 1) + 1 : at + 1,
      );
      if (calls.length === 0 || !calls.every((open) => isPunctuation(s.tokens[open], "("))) {
        if (name === pending[0]) return "unknown";
        result = "handed";
      }
      for (const open of calls) {
        const argument = holdsRead(s, open, read) ? undefined : readUrlArgument(s, open);
        const hides = argument && guess(argument.start, argument.end, { isHelper: true }).hides;
        if (hides === undefined) continue;
        if (hides.handedIn === undefined) return "unknown";
        const caller = findDeclaration(s, open)?.name ?? "";
        if (!names.has(caller)) pending.push(caller);
        names.add(caller);
      }
    }
    return result;
  };
}

/** Whether the name at `index` only leaves the file: `export { request }`, `export default request`. */
const isExported = (s: Scan, index: number) =>
  isModuleListName(s, index) || s.tokens[index - 1]?.text === "default";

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
  if (declaration.member !== undefined) request.member = declaration.member;
  const body = readRequestBody(s, index, declaration);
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
  { operations, declared, functions }: Pick<OperationRead, "operations" | "declared" | "functions">,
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
        ...(declaration.member === undefined ? {} : { member: declaration.member }),
        ...(sites.length > 0 ? { isPathOnly: true } : {}),
      });
      for (const { index, suffix, caller } of sites) {
        const joined = normalizePath(path + suffix);
        const key = JSON.stringify([index, joined]);
        if (seen.has(key)) continue;
        seen.add(key);
        if (caller !== undefined) {
          declared.add(caller.nameIndex);
          functions.set(caller.nameIndex, caller);
        }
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
  }
  if (isPunctuation(s.tokens[cursor], "<")) cursor = findGenericEnd(s.tokens, cursor) + 1;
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
function findReferencedFunctions(
  s: Scan,
  text: string,
  { operations, declared, functions }: OperationRead,
): Pick<ClientModel, "referencedFunctions" | "namedObjects"> {
  const names = new Set(
    operations.flatMap(({ functionName, isPathOnly }) => (isPathOnly ? [] : (functionName ?? []))),
  );
  const referenced = new Set<string>();
  const namedObjects = new Map<string, Map<number, ObjectName[]>>();
  /** By the `{` of an object, the names that lead to it; `undefined` when the client hands it on. */
  const objects = new Map<number, ObjectName[] | undefined>();
  const readScannedFile = () => {
    const { words: unread, holes } = readUnreadWords(text);
    return { path: "", scans: [s, ...holes], unread };
  };
  let file: ReturnType<typeof readScannedFile> | undefined;
  const readObject = ({ open, path }: { open: number; path: string[] }) => {
    if (!objects.has(open)) {
      file ??= readScannedFile();
      const [name, ...rest] = path as [string, ...string[]];
      const { names: found, isHandedOn } = findObjectUses([file], [{ name, path: rest }], { isClient: true });
      objects.set(open, isHandedOn ? undefined : found.filter((item) => item.file === undefined));
    }
    return objects.get(open);
  };
  const own = new Map<string, Declaration[]>();
  for (const item of functions.values()) own.set(item.name, [...(own.get(item.name) ?? []), item]);
  s.tokens.forEach((token, index) => {
    for (const hole of token.holes ?? []) {
      for (const identifier of readIdentifiers(hole)) if (names.has(identifier)) referenced.add(identifier);
    }
    if (token.kind !== "identifier" || !names.has(token.text) || declared.has(index)) return;
    if (own.get(token.text)?.some(({ paramsOpen, end }) => index > paramsOpen && index <= end)) return;
    if (isDeclarationName(s, index) || isModuleListName(s, index)) return;
    const object = findNamedObject(s, index);
    const found = object && readObject(object);
    if (object === undefined || found === undefined) referenced.add(token.text);
    else namedObjects.set(token.text, (namedObjects.get(token.text) ?? new Map()).set(object.open, found));
  });
  return {
    referencedFunctions: referenced,
    namedObjects: new Map([...namedObjects].map(([name, found]) => [name, [...found.values()]])),
  };
}

/** The names of `ObjectMember.containers` that the generated client uses besides declaring them. */
function findReferencedObjects(s: Scan, operations: readonly ClientOperation[]): Set<string> {
  const names = new Set(operations.flatMap(({ member }) => member?.containers ?? []));
  const referenced = new Set<string>();
  s.tokens.forEach((token, index) => {
    for (const hole of token.holes ?? [])
      for (const name of readIdentifiers(hole)) if (names.has(name)) referenced.add(name);
    if (token.kind !== "identifier" || !names.has(token.text)) return;
    const before = s.tokens[index - 1];
    const isDeclared =
      before?.kind === "identifier" && ["const", "let", "var", "function", "typeof"].includes(before.text);
    const isField = isPunctuation(s.tokens[index + 1], "=") && MEMBER_START.has(before?.text ?? "");
    if (isDeclared || isField || isMemberKey(s, index) || isModuleListName(s, index)) return;
    referenced.add(token.text);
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

/** Libraries whose `get("pets")` requests a path below the base URL of the client. */
const HTTP_LIBRARIES = ["axios", "ky", "got"];

/** The names of these libraries and of the clients the source creates with them: `const api = axios.create({ ... })`. */
function findHttpClients(s: Scan): Set<string> {
  const clients = new Set(HTTP_LIBRARIES);
  s.tokens.forEach((token, index) => {
    const isCreated =
      token.kind === "identifier" &&
      HTTP_LIBRARIES.includes(token.text) &&
      isPunctuation(s.tokens[index - 1], "=") &&
      ["create", "extend"].includes(s.tokens[index + 2]?.text ?? "");
    const name = isCreated ? findBoundName(s, index - 1) : undefined;
    if (name !== undefined) clients.add((s.tokens[name] as Token).text);
  });
  return clients;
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
    if (shape.containers !== undefined) member.containers = shape.containers;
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

/** The types after `extends` between a name and its `{`; one with type arguments is left out, as nothing fills them. */
function readParents(s: Scan, start: number, open: number): string[] {
  const parents: string[] = [];
  let from = start;
  while (from < open && s.tokens[from]?.text !== "extends") from++;
  for (from++; from < open; ) {
    const end = Math.min(findListEnd(s, from, open), findWord(s, "implements", from, open));
    const [name, ...rest] = s.tokens.slice(from, end);
    if (name?.kind === "identifier" && rest.length === 0) parents.push(name.text);
    if (s.tokens[end]?.text === "implements") break;
    from = end + 1;
  }
  return parents;
}

function findWord(s: Scan, word: string, start: number, end: number): number {
  let index = start;
  while (index < end && s.tokens[index]?.text !== word) index++;
  return index;
}

/** Merges the parts of every intersection into one member map; a part naming an unknown type adds nothing. */
function resolveIntersections(
  types: Map<string, Map<string, TypeMember>>,
  intersections: Map<string, IntersectionPart[]>,
  isSingle: (name: string) => boolean,
): void {
  const resolve = (name: string, visiting: Set<string>): Map<string, TypeMember> | undefined => {
    const parts = intersections.get(name);
    if (parts === undefined || visiting.has(name)) return types.get(name);
    visiting.add(name);
    const members = new Map<string, TypeMember>();
    for (const part of parts) {
      // A name declared twice may mean another type here.
      if (typeof part === "string" && !isSingle(part)) continue;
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
 * and `interface X extends A { ... }` (how generated clients write an allOf) get the members of every part.
 */
export function readTypes(s: Scan): Map<string, Map<string, TypeMember>> {
  const types = new Map<string, Map<string, TypeMember>>();
  const intersections = new Map<string, IntersectionPart[]>();
  const isSeen = (name: string) => types.has(name) || intersections.has(name);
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
      if (parts !== undefined && !isSeen(name.text)) intersections.set(name.text, parts);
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
    if (open < 0 || (s.match[open] ?? -1) < 0 || isSeen(name.text)) continue;
    const parents = keyword.text === "type" ? [] : readParents(s, index + 2, open);
    // The members of the type itself come last and win over inherited ones.
    if (parents.length > 0) intersections.set(name.text, [...parents, readMembers(s, open)]);
    else types.set(name.text, readMembers(s, open));
  }
  const declared = new Map<string, number>();
  for (const name of readDeclaredTypeNames(s)) declared.set(name, (declared.get(name) ?? 0) + 1);
  const isSingle = (name: string) => declared.get(name) === 1;
  resolveIntersections(types, intersections, isSingle);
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
      operations: read.operations.map(
        ({ functionName: _, member: __, body: ___, ...operation }) => operation,
      ),
      unreadUrls: read.unreadUrls,
      types: new Map(),
      literalTypes: new Set(),
      typeValues: new Map(),
      referencedFunctions: new Set(),
      namedObjects: new Map(),
      referencedObjects: new Set(),
      wrappers: new Map(),
    };
  }
  const { referencedFunctions, namedObjects } = findReferencedFunctions(s, text, read);
  const literalTypes = readLiteralTypes(s);
  return {
    operations: read.operations,
    unreadUrls: read.unreadUrls,
    types: readTypes(s),
    literalTypes,
    typeValues: readTypeValues(s, {
      declared: readDeclaredTypeNames(s),
      literalTypes,
      typeParameters: readTypeParameters(s),
    }),
    referencedFunctions,
    namedObjects,
    referencedObjects: findReferencedObjects(s, read.operations),
    wrappers: findWrappers(s, referencedFunctions),
  };
}

/** The first and the last token of every `interface` and `type` declaration. */
function findTypeRanges(s: Scan): [number, number][] {
  const ranges: [number, number][] = [];
  for (let index = 0; index < s.tokens.length; index++) {
    const { kind, text } = s.tokens[index] as Token;
    if (kind !== "identifier" || s.tokens[index + 1]?.kind !== "identifier") continue;
    let end = -1;
    if (text === "interface") {
      let open = index + 2;
      while (open < s.tokens.length && !["{", "}", ";"].includes(s.tokens[open]?.text ?? "")) open++;
      end = s.match[open] ?? -1;
    } else if (text === "type") {
      let equals = index + 2;
      if (isPunctuation(s.tokens[equals], "<")) equals = findGenericEnd(s.tokens, equals) + 1;
      if (isPunctuation(s.tokens[equals], "=")) end = findAliasEnd(s, equals + 1) - 1;
    }
    if (end <= index) continue;
    ranges.push([index, end]);
    index = end;
  }
  return ranges;
}

/** The scan without its `interface` and `type` declarations, whose paths are no requests. */
function withoutTypes(s: Scan): Scan {
  const kept: Token[] = [];
  let from = 0;
  for (const [start, end] of [...findTypeRanges(s), [s.tokens.length, 0] as const]) {
    for (let index = from; index < start; index++) kept.push(s.tokens[index] as Token);
    from = end + 1;
  }
  return scanTokens(kept);
}

/**
 * The scan of a file whose exports a client passes on, and every operation that some code in it may request; no
 * operations when a request in it shows no path, so that it may be any. A function that gets its path makes none by itself.
 */
export function readPassedOnFile(text: string): { s: Scan; operations: ClientOperation[] | undefined } {
  const { s, doubtLine } = scanSource(text);
  const { operations, isIncomplete } = readOperations(
    markConstantHoles(doubtLine === undefined ? withoutTypes(s) : s),
  );
  return { s, operations: isIncomplete ? undefined : operations };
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

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
/**
 * An attribute of a template whose value is code: `@submit="save"`, `:items="api.list"`, `v-if="..."` and `v-on:click` of
 * Vue, `(click)`, `[items]` and `*ngIf` of Angular, `onclick` of HTML. The value of any other (`type="submit"`) is text.
 */
const CODE_ATTRIBUTE = /\s(?:[@:#*([]|v-|x-|on)[^\s=<>"'`]*=(?:"([^"]*)"|'([^']*)')/g;

/** Whether a file holds nothing but script; `.vue`, `.svelte` and `.html` files hold templates too. */
export const isScriptFile = (path: string) => SCRIPT_FILE.test(path);

/** The code in the attributes of the templates of a file, one piece per attribute; none in a script. */
export function readTemplateCode(text: string, path: string): string[] {
  if (isScriptFile(path)) return [];
  return [...text.matchAll(CODE_ATTRIBUTE)].map((match) => match[1] ?? match[2] ?? "");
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
export function readIdentifiers(text: string, path = "source.ts"): Set<string> {
  const identifiers = readHiddenWords(text);
  const s = scan(text);
  for (const token of s.tokens) if (token.kind === "identifier") identifiers.add(token.text);
  for (const name of findNamedMembers(s).keys()) identifiers.add(name);
  for (const code of readTemplateCode(text, path))
    for (const name of readIdentifiers(code)) identifiers.add(name);
  return identifiers;
}

/**
 * The members a source reads by name: `client.addPet` for each `x.y`, and `.addPet` for each one it calls. They show
 * that an object is used by the names of its members, not handed to code with names of its own.
 */
export function readMemberUses(text: string): Set<string> {
  const { tokens } = scan(text);
  const uses = new Set<string>();
  tokens.forEach((token, index) => {
    const isMember = isPunctuation(tokens[index - 1], ".") || isPunctuation(tokens[index - 1], "?.");
    if (token.kind !== "identifier" || !isMember) return;
    const owner = tokens[index - 2];
    if (owner?.kind === "identifier") uses.add(`${owner.text}.${token.text}`);
    const end = isPunctuation(tokens[index + 1], "<") ? findGenericEnd(tokens, index + 1) : index;
    if (isPunctuation(tokens[end + 1], "(")) uses.add(`.${token.text}`);
  });
  return uses;
}
