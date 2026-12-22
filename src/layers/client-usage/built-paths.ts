import { type Token, tokenize } from "../persisted-enums/tokenize.js";
import { findExpressionEnd, findListEnd, readCalleeName, skipGenericBackwards } from "./declarations.js";
import { CONSTANT_HOLE, HTTP_METHODS, normalizePath } from "./paths.js";
import { countClosedAngles, isPunctuation, type Scan } from "./type-shape.js";

/** An expression of tokens `[start, end)` that builds a request path; no paths when the reader cannot tell them. */
export type BuiltPath = { start: number; end: number; paths: string[] };

type Options = {
  s: Scan;
  /** The scan of the tokens of a template hole. */
  scanTokens(tokens: Token[]): Scan;
  /** Whether the value of an expression at `index` comes from a parameter of a function around it. */
  isParameter(index: number, expression: readonly Token[]): boolean;
  /** Whether the call whose arguments open at `open` requests the URL it gets. */
  isRequest(open: number): boolean;
};

/** What an expression may be: texts, or arrays of texts. */
type Value = { texts: string[] } | { lists: string[][] };

/** Tokens to evaluate, and the token of the source around which their names mean something. */
type Expression = { s: Scan; start: number; end: number; at: number };

/** More values than this are not told one by one. */
const MAX_VALUES = 64;
/** How many constants may lead to each other. */
const MAX_DEPTH = 6;
// biome-ignore lint/suspicious/noTemplateCurlyInString: a hole is written as in the text of a token.
const PARAMETER_HOLE = "${}";
const KEEPS_ARRAY = new Set(["filter", "map", "flat", "slice"]);
const KEEPS_TEXT = new Set(["toString", "trim", "href", "replace", "replaceAll", "toLowerCase"]);
const CHANGES_ARRAY = new Set(["push", "unshift", "splice", "pop", "shift", "reverse", "sort"]);
const WRAPPERS = new Set(["String", "encodeURI", "URL"]);
/** Functions that join their arguments to a path: `urlJoin(base, "pets")`, `combineURLs(...)`. */
const JOINS = /join|combine/i;
/** Functions that make a URL of the names they get: `buildUrl("pets", id)`. */
const MAKES_URL = /^(?!(?:en|de)code)(?!.*params).*(?:url|uri|path|endpoint)/i;
const URL_KEY = /^(?:url|uri|endpoint)$/i;
const METHODS: ReadonlySet<string> = new Set(HTTP_METHODS);

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);
const isLink = (token: Token | undefined) => isPunctuation(token, ".") || isPunctuation(token, "?.");

/** The items between the bracket at `open` and its pair. */
function readItems(s: Scan, open: number): { start: number; end: number }[] {
  const close = s.match[open] ?? -1;
  const items: { start: number; end: number }[] = [];
  for (let start = open + 1; start < close; ) {
    const end = findListEnd(s, start, close);
    if (end > start) items.push({ start, end });
    start = end + 1;
  }
  return items;
}

/** Every combination of one value of each part, `undefined` for too many. */
function combine(parts: readonly (readonly string[])[]): string[][] | undefined {
  let combined: string[][] = [[]];
  for (const part of parts) {
    combined = combined.flatMap((before) => part.map((value) => [...before, value]));
    if (combined.length > MAX_VALUES) return undefined;
  }
  return combined;
}

/** The first token outside brackets that passes the test, -1 when none does. */
function findOutside({ s, start, end }: Expression, test: (index: number) => boolean): number {
  for (let index = start; index < end; index++) {
    if (test(index)) return index;
    index = Math.max(index, s.match[index] ?? index);
  }
  return -1;
}

/** The start of the value whose member is read by the `.` at `dot`: `[a, b]` of `[a, b].filter(Boolean).join`. */
function findOwner(s: Scan, dot: number): number {
  let start = dot - 1;
  for (;;) {
    while (isPunctuation(s.tokens[start], "!")) start--;
    if (isPunctuation(s.tokens[start], ")") || isPunctuation(s.tokens[start], "]")) {
      start = s.match[start] ?? -1;
      if (start < 0) return dot;
      const before = s.tokens[start - 1];
      if (countClosedAngles(before) > 0) start = skipGenericBackwards(s.tokens, start - 1);
      const isCalled =
        isWord(before) && !["return", "await", "case", "of", "in"].includes(before?.text ?? "");
      if (isCalled) start--;
    }
    if (isLink(s.tokens[start - 1])) start -= 2;
    else return isWord(s.tokens[start - 1], "new") ? start - 1 : start;
  }
}

/** Reads the values an expression may have; `undefined` for one that the reader cannot tell. */
function createEvaluator({ s: source, scanTokens, isParameter }: Options) {
  const constants = new Map<string, number[]>();
  source.tokens.forEach((token, index) => {
    if (isWord(token) && ["const", "let", "var"].includes(source.tokens[index - 1]?.text ?? ""))
      constants.set(token.text, [...(constants.get(token.text) ?? []), index]);
  });

  /** The values of the constants read so far; one that is being read leads to itself and is a hole. */
  const known = new Map<number, Value | undefined>();

  const readTexts = (expression: Expression, depth: number): string[] | undefined => {
    const value = evaluate(expression, depth);
    if (value === undefined) return undefined;
    return "texts" in value ? value.texts : value.lists.map((items) => items.join(","));
  };

  /** The arrays that a list of items, each a value or `...array`, may give. */
  const readLists = (
    { s, at }: Expression,
    items: readonly { start: number; end: number }[],
    depth: number,
  ): string[][] | undefined => {
    let lists: string[][] = [[]];
    for (const { start, end } of items) {
      const isSpread = isPunctuation(s.tokens[start], ".") && isPunctuation(s.tokens[start + 1], ".");
      const value = evaluate({ s, start: isSpread ? start + 3 : start, end, at }, depth);
      if (value === undefined) return undefined;
      const added = "lists" in value ? value.lists : value.texts.map((text) => [text]);
      lists = lists.flatMap((before) => added.map((list) => [...before, ...list]));
      if (lists.length > MAX_VALUES) return undefined;
    }
    return lists;
  };

  /** A name: a hole, and the value of a constant of the file besides. */
  const readName = ({ s, start, end, at }: Expression, depth: number): Value | undefined => {
    const expression = s.tokens.slice(start, end);
    const { text: name } = s.tokens[start] as Token;
    const [declared, ...others] = end === start + 1 ? (constants.get(name) ?? []) : [];
    const hole = isParameter(at, expression) ? PARAMETER_HOLE : CONSTANT_HOLE;
    if (declared === undefined || others.length > 0) return { texts: [hole] };
    const { tokens } = source;
    let equals = declared + 1;
    while (equals < tokens.length && !["=", ";"].some((sign) => isPunctuation(tokens[equals], sign)))
      equals++;
    if (!isPunctuation(tokens[equals], "=")) return { texts: [hole] };
    if (depth >= MAX_DEPTH) return undefined;
    if (!known.has(declared)) {
      known.set(declared, { texts: [hole] });
      const end = findExpressionEnd(source, equals + 1);
      known.set(declared, evaluate({ s: source, start: equals + 1, end, at: declared }, depth + 1));
    }
    const value = known.get(declared);
    if (value === undefined) return undefined;
    if ("texts" in value) return { texts: [...new Set([hole, ...value.texts])] };
    const isChanged = tokens.some(
      (token, index) =>
        isWord(token, name) &&
        isLink(tokens[index + 1]) &&
        CHANGES_ARRAY.has(tokens[index + 2]?.text ?? "") &&
        isPunctuation(tokens[index + 3], "("),
    );
    return isChanged ? undefined : value;
  };

  const readTemplate = ({ s, start, at }: Expression, depth: number): string[] | undefined => {
    const { text, holes = [] } = s.tokens[start] as Token;
    if (holes.length === 0) return [text];
    const between = text.split(/\$\{\}|\{=\}/);
    const parts: string[][] = [[between[0] ?? ""]];
    for (const [position, hole] of holes.entries()) {
      const inner = scanTokens(tokenize(hole, "typescript"));
      const values = readTexts({ s: inner, start: 0, end: inner.tokens.length, at }, depth);
      if (values === undefined) return undefined;
      parts.push(values, [between[position + 1] ?? ""]);
    }
    return combine(parts)?.map((part) => part.join(""));
  };

  /** A value without the members read from it, and the index after it. */
  const readPrimary = (
    expression: Expression,
    depth: number,
  ): { value: Value | undefined; next: number } | undefined => {
    const { s, start, end, at } = expression;
    const first = s.tokens[start];
    const close = s.match[start] ?? -1;
    if (first?.kind === "string") return { value: toValue(readTemplate(expression, depth)), next: start + 1 };
    if (isPunctuation(first, "("))
      return { value: evaluate({ s, start: start + 1, end: close, at }, depth), next: close + 1 };
    if (isPunctuation(first, "[")) {
      const lists = readLists(expression, readItems(s, start), depth);
      return { value: lists && { lists }, next: close + 1 };
    }
    const name = isWord(first, "new") ? start + 1 : start;
    if (!isWord(s.tokens[name])) return undefined;
    if (isPunctuation(s.tokens[name + 1], "(")) {
      const [argument] = readItems(s, name + 1);
      const next = (s.match[name + 1] ?? end) + 1;
      if (!WRAPPERS.has(s.tokens[name]?.text ?? "") || argument === undefined) return undefined;
      return { value: evaluate({ s, ...argument, at }, depth), next };
    }
    return { value: readName({ s, start: name, end: name + 1, at }, depth), next: name + 1 };
  };

  const toValue = (texts: string[] | undefined): Value | undefined => texts && { texts };

  /** One operand: a value and the members read from it. */
  const readOperand = (expression: Expression, depth: number): Value | undefined => {
    const { s, start, end, at } = expression;
    const hole = (): Value => ({
      texts: [isParameter(at, s.tokens.slice(start, end)) ? PARAMETER_HOLE : CONSTANT_HOLE],
    });
    const primary = readPrimary(expression, depth);
    if (primary === undefined) return hole();
    let { value, next } = primary;
    while (next < end) {
      if (isPunctuation(s.tokens[next], "!")) {
        next++;
        continue;
      }
      if (isWord(s.tokens[next], "as") || isWord(s.tokens[next], "satisfies")) break;
      if (!isLink(s.tokens[next])) return hole();
      const { text: member = "" } = s.tokens[next + 1] ?? {};
      const open = isPunctuation(s.tokens[next + 2], "(") ? next + 2 : -1;
      const items = open < 0 ? [] : readItems(s, open);
      next = open < 0 ? next + 2 : (s.match[open] ?? end) + 1;
      if (value === undefined) return undefined;
      if (member === "concat") {
        const added = readLists(expression, items, depth);
        if (added === undefined) return undefined;
        if ("lists" in value) {
          const { lists } = value;
          value = { lists: lists.flatMap((before) => added.map((list) => [...before, ...list])) };
        } else {
          const { texts } = value;
          value = { texts: texts.flatMap((before) => added.map((list) => before + list.join(""))) };
        }
      } else if ("lists" in value && member === "join") {
        const separators: string[] | undefined =
          items[0] === undefined ? [","] : readTexts({ s, ...items[0], at }, depth);
        const { lists } = value;
        value = toValue(separators?.flatMap((separator) => lists.map((list) => list.join(separator))));
      } else if (!("lists" in value ? KEEPS_ARRAY : KEEPS_TEXT).has(member)) return hole();
    }
    return value;
  };

  function evaluate(expression: Expression, depth: number): Value | undefined {
    const { s, start, end, at } = expression;
    const isAt = (sign: string) => (index: number) => isPunctuation(s.tokens[index], sign);
    const readEither = (...ranges: [number, number][]): Value | undefined => {
      const values = ranges.map(([from, to]) => evaluate({ s, start: from, end: to, at }, depth));
      if (values.includes(undefined)) return undefined;
      const lists = values.flatMap((value) => (value && "lists" in value ? value.lists : []));
      if (lists.length > 0) return { lists };
      return { texts: values.flatMap((value) => (value && "texts" in value ? value.texts : [])) };
    };
    const question = findOutside(
      expression,
      (index) => isAt("?")(index) && !isAt("?")(index + 1) && !isAt("?")(index - 1),
    );
    if (question >= 0) {
      let depthOfCondition = 0;
      const colon = findOutside({ ...expression, start: question + 1 }, (index) => {
        if (isAt("?")(index) && !isAt("?")(index + 1) && !isAt("?")(index - 1)) depthOfCondition++;
        return isAt(":")(index) && depthOfCondition-- === 0;
      });
      return colon < 0 ? undefined : readEither([question + 1, colon], [colon + 1, end]);
    }
    const either = findOutside(expression, (index) =>
      ["?", "|", "&"].some((sign) => isAt(sign)(index) && isAt(sign)(index + 1)),
    );
    if (either >= 0) return readEither([start, either], [either + 2, end]);
    const parts: string[][] = [];
    for (let from = start; from < end; ) {
      const plus = findOutside({ ...expression, start: from }, isAt("+"));
      const until = plus < 0 ? end : plus;
      if (parts.length === 0 && plus < 0) return readOperand({ s, start: from, end, at }, depth);
      const texts = readTexts({ s, start: from, end: until, at }, depth);
      if (texts === undefined) return undefined;
      parts.push(texts);
      from = until + 1;
    }
    return toValue(combine(parts)?.map((part) => part.join("")));
  }

  return { evaluate: (start: number, end: number) => evaluate({ s: source, start, end, at: start }, 0) };
}

/** The path of a built text, below a base URL that may stand in front; `undefined` for a text that names none. */
function toPath(text: string): string | undefined {
  const path = text
    .replace(/^(?:[a-z][a-z\d+.-]*:)?\/\/[^/]*/i, "")
    .replace(/^(?:\$\{\}|\{=\})(?:[:.]?(?:\$\{\}|\{=\}|\d+(?=\/|$)))*/, "")
    .replace(/^(?:\.{0,2}\/)+/, "");
  const [names = ""] = path.replace(/\$\{\}|\{=\}/g, "").split("?");
  return /[a-z\u00c0-\uffff]/i.test(names) && !/[\s<>"]/.test(names) && !names.includes("://")
    ? normalizePath(`/${path}`)
    : undefined;
}

/**
 * The request paths that code puts together other than by `+` behind a literal path: arrays joined with a `/`,
 * `concat`, `new URL("pets", base)`, helpers such as `urlJoin(base, "pets")`, a `pathname` that is set, a template with
 * one of these in a hole, and a relative path that a request gets (`fetch("pets")`). A text that is no path adds one
 * nobody asks about; one that the reader cannot tell has no paths, so its operation is never "not called".
 */
export function findBuiltPaths(options: Options): BuiltPath[] {
  const { s, isRequest } = options;
  const { tokens, match } = s;
  const { evaluate } = createEvaluator(options);
  const found: BuiltPath[] = [];
  const add = (start: number, end: number, texts: string[] | undefined) => {
    if (texts === undefined) found.push({ start, end, paths: [] });
    else {
      const paths = new Set(texts.flatMap((text) => toPath(text) ?? []));
      if (paths.size > 0) found.push({ start, end, paths: [...paths] });
    }
  };
  const readTexts = (start: number, end: number) => {
    const value = evaluate(start, end);
    if (value === undefined) return undefined;
    return "texts" in value ? value.texts : [];
  };
  /** Adds the call at `[start, end)` with the operands that `+` puts in front of it and behind it. */
  const addJoined = (start: number, end: number) => {
    let from = start;
    while (isPunctuation(tokens[from - 1], "+") && from > 1) from = findOwner(s, from - 1);
    const to = isPunctuation(tokens[end], "+") ? findExpressionEnd(s, end + 1) : end;
    add(from, to, readTexts(from, to));
  };
  const isPathArgument = ({ start }: { start: number }) => !isPunctuation(tokens[start], "{");

  /** The arguments of a helper that makes a path of them. */
  const readHelper = (open: number, name: string) => {
    const items = readItems(s, open).filter(isPathArgument);
    const isNamed = items.some(({ start }) => tokens[start]?.kind === "string");
    const isJoined = JOINS.test(name);
    const isWritten = items.some(({ start }) => tokens[start]?.text.startsWith("/"));
    if (!isNamed || (!isJoined && (!MAKES_URL.test(name) || isWritten))) return;
    let lists: string[][] | undefined = [[]];
    const shorter: string[][] = [];
    for (const { start, end } of items) {
      const value = evaluate(start, end);
      const added = value && ("lists" in value ? value.lists : value.texts.map((text) => [text]));
      if (lists === undefined || added === undefined) lists = undefined;
      else {
        shorter.push(...lists);
        lists = lists.flatMap((before) => added.map((list) => [...before, ...list]));
        if (lists.length > MAX_VALUES) lists = undefined;
      }
    }
    const all = lists && [...lists, ...(isJoined ? [] : shorter)];
    add(
      open,
      (match[open] ?? open) + 1,
      all?.map((list) => list.join("/")),
    );
  };

  const readCall = (open: number) => {
    const close = match[open] ?? -1;
    const name = readCalleeName(s, open);
    if (name === undefined || close < 0) return;
    const items = readItems(s, open);
    const [first] = items;
    if (isWord(tokens[open - 2], "new") && name === "URL") {
      if (first !== undefined) add(open - 2, close + 1, readTexts(first.start, first.end));
      return;
    }
    const dot = isLink(tokens[open - 2]) ? open - 2 : -1;
    const isPathModule = ["path", "posix"].includes(tokens[dot - 1]?.text ?? "");
    const isJoin = name === "join" && dot >= 0 && items.length === 1 && !isPathModule;
    if (isJoin || (name === "concat" && dot >= 0)) {
      const isSlash = first !== undefined && tokens[first.start]?.text.includes("/") === true;
      const start = findOwner(s, dot);
      const isText = [start, ...items.map((item) => item.start)].some((at) => tokens[at]?.kind === "string");
      const value = isJoin ? isSlash : isText;
      const texts = value ? readTexts(start, close + 1) : [];
      // Only an array that is written out is known to be one here; a request that gets another fails on its own.
      if (value && (texts !== undefined || isPunctuation(tokens[start], "["))) addJoined(start, close + 1);
    } else readHelper(open, name);
    if (!isRequest(open)) return;
    for (const { start, end } of items.filter(isPathArgument).slice(0, 2)) {
      const { kind, text = "" } = tokens[start] ?? {};
      if (kind === "string" && end === start + 1 && METHODS.has(text.toLowerCase())) continue;
      const texts = readTexts(start, end);
      const isOpaque = texts?.every((value) => /\/\{=\}/.test(value) && toPath(value) === undefined);
      const isJoined = tokens.slice(start, end).some((token) => isWord(token, "join"));
      add(start, end, isOpaque && isJoined && texts?.length !== 0 ? undefined : texts);
      break;
    }
  };

  tokens.forEach((token, index) => {
    if (isPunctuation(token, "(")) readCall(index);
    else if (token.holes?.some((hole) => /["'`[]/.test(hole))) {
      const texts = readTexts(index, index + 1);
      add(
        index,
        index + 1,
        texts?.filter((text) => text.includes("/")),
      );
    } else if (isWord(token, "pathname") && isLink(tokens[index - 1])) {
      const value = isPunctuation(tokens[index + 1], "+") ? index + 3 : index + 2;
      const isSet = isPunctuation(tokens[value - 1], "=") && !isPunctuation(tokens[value], "=");
      if (isSet) add(value, findExpressionEnd(s, value), readTexts(value, findExpressionEnd(s, value)));
    } else if (isWord(token) && URL_KEY.test(token.text) && isPunctuation(tokens[index + 1], ":")) {
      const open = s.block[index] ?? -1;
      if (!isPunctuation(tokens[open - 1], "(")) return;
      const end = findListEnd(s, index + 2, match[open] ?? index);
      // What is written with a `/` and was not read is reported as such.
      if (tokens.slice(index + 2, end).some(({ kind, text }) => kind === "string" && text.includes("/")))
        return;
      add(index + 2, end, readTexts(index + 2, end));
    }
  });
  return found;
}
