import { type Token, tokenize } from "../persisted-enums/tokenize.js";
import { findDeclaration, findExpressionEnd, findInitializer } from "./declarations.js";
import { CONSTANT_HOLE, HTTP_METHODS, readPath } from "./paths.js";
import { isPunctuation, type Scan } from "./type-shape.js";

/**
 * The one place that decides what a request may ask for when it does not plainly show its path (`${this.url}/${id}`,
 * `[BASE, "pets", id].join("/")`, `PETS + "/" + id`): every path text that the expression reaches, in it or through the
 * names in it, with the rest of the expression behind it. Such a path only keeps the class of an operation, so a text
 * too many costs little and nothing here has to evaluate code.
 */
type Options = {
  s: Scan;
  /** Whether the value of an expression at `index` comes from a parameter of a function around it. */
  isParameter(index: number, expression: readonly Token[]): boolean;
  /** The tokens that operations were read from. */
  read: ReadonlySet<number>;
  /** Paths that a base nobody names may hold: what a class passes to `super`, a `baseURL`. */
  bases: readonly string[];
};

/**
 * What an expression may request. Without a path that it reaches, it either gets a text from the callers of its function
 * (`handedIn`, a `path` by its name or some `value`) or shows none (`isUnknown`).
 */
export type Guess = { paths: string[]; handedIn?: "path" | "value"; isUnknown?: boolean };

/** A path text; `isPart` when code may put more behind it than the expression shows. */
type PathText = { path: string; isRead: boolean; isPart: boolean };

/** One operand of a `+` or one part of a template literal. */
type Piece = { text: string } | { tokens: readonly Token[] };

/** The tokens of a value; `isVariable` for one of a plain name, not of a member. */
type Value = { start: number; end: number; isVariable: boolean };

const PARAMETER_HOLE = "{}";
const HOLES = /\$\{\}|\{=?\}/g;
const METHODS: ReadonlySet<string> = new Set(HTTP_METHODS);
const DECLARES = /^(?:const|let|var|private|protected|public|readonly|static)$/;
/** How many names may lead to each other. */
const MAX_DEPTH = 4;
/** Names of a parameter that holds a path, which the callers write, and not a value in one. */
const PATH_NAME = /(?:url|uri|path|pathname|endpoint|route|resource|href|input)$/i;
/** Functions that join their arguments to a path: `urlJoin(base, "pets")`, `combineURLs(...)`. */
export const JOINS = /^(?!.*(?:query|param)).*(?:join|combine|concat)/i;

const isWord = (token: Token | undefined) => token?.kind === "identifier";
const isLink = (token: Token | undefined) => isPunctuation(token, ".") || isPunctuation(token, "?.");
const isOneOf = (token: Token | undefined, signs: readonly string[]) =>
  token?.kind === "punctuation" && signs.includes(token.text);

/** The tokens with those of every template hole behind the literal. */
const flatten = (tokens: readonly Token[]): Token[] =>
  tokens.flatMap((token) => [
    token,
    ...(token.holes ?? []).flatMap((hole) => flatten(tokenize(hole, "typescript"))),
  ]);

/** Whether the text names something of a path once its holes are gone. */
const hasName = (text: string) => /[a-z\u00c0-\uffff]/i.test(text.replace(/\$?\{[^{}]*\}/g, ""));

const dropQuery = (text: string) => text.split("?")[0] as string;

/** A media type, which holds a `/` and is no path. */
const MEDIA_TYPE = /^(?:application|audio|font|image|message|model|multipart|text|video)\//;

/** The path text of a string: one that was read as a path, or a word or a relative path (`api/pets`). */
function toPathText(text: string): PathText[] {
  const read = readPath(text);
  const path = dropQuery(read ?? text.replace(/^(?:\$\{\}|\{=\})+/, "").replace(/^[./]+/, ""));
  if (read === undefined && /^[a-z][a-z\d+.-]*:/i.test(text)) return [];
  const isText = hasName(path) && !/[\s"<>&;=*]/.test(path.replace(HOLES, ""));
  if (!isText || METHODS.has(path.toLowerCase()) || MEDIA_TYPE.test(path)) return [];
  return [{ path, isRead: read !== undefined, isPart: false }];
}

/** The operands of `+` outside brackets, template literals in parts; the whole expression when it may be one of several. */
function splitPieces(tokens: readonly Token[]): Piece[] {
  const operands: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (isOneOf(token, ["(", "[", "{"])) depth++;
    if (isOneOf(token, [")", "]", "}"])) depth--;
    if (depth === 0 && isOneOf(token, ["?", "|", "&"])) return [{ tokens }];
    if (depth === 0 && isPunctuation(token, "+")) operands.push([]);
    else operands.at(-1)?.push(token);
  }
  return operands.flatMap((operand): Piece[] => {
    const [first, ...others] = operand;
    if (first?.kind !== "string" || others.length > 0) return [{ tokens: operand }];
    const texts = first.text.split(/\$\{\}|\{=\}/);
    if (first.holes === undefined) return [{ text: first.text }];
    return texts.flatMap((text, at) => {
      const hole = first.holes?.[at];
      return [{ text }, ...(hole === undefined ? [] : splitPieces(tokenize(hole, "typescript")))];
    });
  });
}

/**
 * The values that code gives a name: `url = ...`, `url += ...`, `pets: ...`, `parts.push(...)`, `to.pathname = ...` and
 * what a function of that name returns.
 */
function readValues(s: Scan): Map<string, Value[]> {
  const { tokens, match } = s;
  const values = new Map<string, Value[]>();
  const add = (index: number, start: number, end = findExpressionEnd(s, start)) => {
    const name = (tokens[index] as Token).text;
    const value = { start, end, isVariable: !isLink(tokens[index - 1]) };
    const known = values.get(name);
    if (known === undefined) values.set(name, [value]);
    else known.push(value);
  };
  tokens.forEach((token, index) => {
    let next = index + 1;
    if (isPunctuation(token, "=>") || (isWord(token) && token.text === "return")) {
      const around = isPunctuation(tokens[next], "{") ? undefined : findDeclaration(s, next);
      if (around !== undefined) add(around.nameIndex, next);
      return;
    }
    if (!isWord(token)) return;
    if (isOneOf(tokens[next], ["?", "!"])) next++;
    // `const urls: Record<Kind, string> = ...`
    if (DECLARES.test(tokens[index - 1]?.text ?? "")) next = Math.max(next, findInitializer(s, next));
    if (isPunctuation(tokens[next], "+") && isPunctuation(tokens[next + 1], "=")) next++;
    const isGiven = isPunctuation(tokens[next], "=") && !isPunctuation(tokens[next + 1], "=");
    if (isGiven || isPunctuation(tokens[next], ":")) {
      const isFunction =
        ["async", "function"].includes(tokens[next + 1]?.text ?? "") ||
        [tokens[next + 2], tokens[(match[next + 1] ?? -2) + 1]].some((after) => isPunctuation(after, "=>"));
      if (isFunction) return;
      add(index, next + 1);
      if (token.text === "pathname" && isLink(tokens[index - 1])) add(index - 2, next + 1);
    } else if (isLink(tokens[next]) && ["push", "unshift"].includes(tokens[next + 1]?.text ?? ""))
      add(index, next + 3, match[next + 2] ?? next);
  });
  return values;
}

const ENDS_BEFORE = [",", "=", ":", "?", "{", "}", ";", "=>", "|", "&"];
const BUILDS_TEXT = /^(?:join|concat|replace(?:All)?)$/;

/** The expression around the string at `index`: the argument, the value or the branch of a condition that holds it. */
export function findExpression(s: Scan, index: number): { start: number; end: number } {
  const { tokens, match } = s;
  /** Whether the bracket at `open` is a part of a longer expression: `(a + b).replace(...)`, `[a, b].join("/")`. */
  const goesOn = (open: number) => {
    const callee = tokens[open - 1];
    if (isPunctuation(tokens[open], "(") && isWord(callee) && callee?.text !== "return")
      return isLink(tokens[open - 2]) && BUILDS_TEXT.test(callee?.text ?? "");
    const next = tokens[(match[open] ?? open) + 1];
    return isLink(next) || isPunctuation(next, "+");
  };
  let start = index;
  for (; start > 0; start--) {
    const before = tokens[start - 1] as Token;
    if (before.kind === "identifier" && before.text === "return") break;
    if (isOneOf(before, [")", "]"])) start = (match[start - 1] ?? start) + 1;
    else if (isOneOf(before, ENDS_BEFORE)) break;
    else if (isOneOf(before, ["(", "["]) && !goesOn(start - 1)) break;
  }
  const limit = findExpressionEnd(s, start);
  let end = start;
  while (end < limit && !(end > index && isOneOf(tokens[end], [":", "?"])))
    end = Math.max(end, match[end] ?? end) + 1;
  return { start, end: Math.min(end, limit) };
}

/** The `}` of the object literal at `open`: the options of a call name no path. */
function skipOptions(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    if (isPunctuation(tokens[index], "{")) depth++;
    if (isPunctuation(tokens[index], "}") && --depth === 0) return index;
  }
  return tokens.length;
}

export function createPathGuesser({ s, isParameter, read, bases }: Options) {
  const values = readValues(s);

  /** The values of a name that code at `at` may mean: those of the function around it, else any in the file. */
  const findValues = (name: Token, isMember: boolean, at: number): Value[] => {
    const all = values.get(name.text) ?? [];
    if (all.length === 0 || isMember) return all;
    for (let around = findDeclaration(s, at); around; around = findDeclaration(s, around.nameIndex)) {
      const { nameIndex, end } = around;
      const own = all.filter((span) => span.isVariable && span.start > nameIndex && span.end <= end + 1);
      if (own.length > 0) return own;
    }
    return isParameter(at, [name]) ? [] : all;
  };

  /** What stands behind a path text: literal text and a hole for anything else, up to the query string. */
  const readRest = (pieces: readonly Piece[], at: number): string => {
    let rest = "";
    for (const piece of pieces) {
      if ("text" in piece) {
        rest += piece.text;
        if (piece.text.includes("?")) break;
        continue;
      }
      // `(id ? "/" + id : "")` adds a segment; the `/` of `join("/")` does not.
      const flat = flatten(piece.tokens);
      const isSegment = flat.some(
        ({ kind, text }, index) =>
          kind === "string" &&
          /^\/(?!\?)/.test(text) &&
          !(isPunctuation(flat[index - 1], "(") && isWord(flat[index - 2])),
      );
      rest += `${isSegment ? "/" : ""}${isParameter(at, piece.tokens) ? PARAMETER_HOLE : CONSTANT_HOLE}`;
    }
    return dropQuery(rest);
  };

  /** `["/api/pets", id].join("/")`, which was read as a whole; its items are no paths of their own. */
  const isReadList = (start: number, end: number) => isPunctuation(s.tokens[start], "[") && read.has(end - 1);

  type Reach = { at: number; seen: Set<number>; depth: number };

  /** The path texts in the tokens and behind the names in them. */
  const readTexts = (tokens: readonly Token[], { at, seen, depth }: Reach): PathText[] => {
    const flat = flatten(tokens);
    const joins = flat.some(
      ({ text }, index) =>
        isPunctuation(flat[index + 1], "(") &&
        (text === "join" ? flat[index + 2]?.text === "/" : JOINS.test(text)),
    );
    const hasBrackets = flat.some((token) => isOneOf(token, ["(", "["]));
    /** Whether more of the path follows the text that ends at `index`, which was read without it. */
    const goesOn = (index: number, { path }: PathText) => {
      const [next, after] = flat.slice(index + 1, index + 3);
      if (isPunctuation(next, "+")) return path.endsWith("/") || after?.text.startsWith("/") === true;
      if (!joins) return false;
      return isPunctuation(next, "(") || (isPunctuation(next, ",") && !isOneOf(after, [")", "]"]));
    };
    const found: PathText[] = [];
    const addTexts = (index: number, texts: readonly PathText[]) => {
      for (const text of texts)
        found.push({ ...text, isPart: text.isPart || goesOn(index, text) || (hasBrackets && !text.isRead) });
    };
    for (let index = 0; index < flat.length; index++) {
      const token = flat[index] as Token;
      if (isPunctuation(token, "{") && isOneOf(flat[index - 1], ["(", ","])) index = skipOptions(flat, index);
      const isCompared = [index - 2, index + 1].some((at) =>
        ["==", "!="].includes(`${flat[at]?.text}${flat[at + 1]?.text}`),
      );
      if (token.kind === "string" && !isCompared) addTexts(index, toPathText(token.text));
      if (!isWord(token) || depth >= MAX_DEPTH) continue;
      const chain = [token];
      for (; isLink(flat[index + 1]) && isWord(flat[index + 2]); index += 2)
        chain.push(flat[index + 2] as Token);
      // `ENDPOINTS.pets`: the member says most, then the object that holds it.
      for (let part = chain.length - 1; part >= 0; part--) {
        const own = findValues(chain[part] as Token, part > 0, at).filter(
          ({ start, end }) => !seen.has(start) && !isReadList(start, end),
        );
        for (const { start } of own) seen.add(start);
        const texts = own.flatMap(({ start, end }) =>
          readPieces(splitPieces(s.tokens.slice(start, end)), { at: start, seen, depth: depth + 1 }),
        );
        addTexts(index, texts);
        if (texts.length > 0) break;
      }
    }
    return found;
  };

  /** The path texts of the first piece that has one, each with what stands behind it. */
  const readPieces = (all: readonly Piece[], reach: Reach): PathText[] => {
    // A literal path was read where it stands, with a base in front of it and what follows.
    const isPlain = (piece: Piece) =>
      "text" in piece && piece.text.startsWith("/") && hasName(dropQuery(piece.text));
    const pieces = all.slice(Math.max(0, all.findIndex(isPlain)));
    for (const [index, piece] of pieces.entries()) {
      const texts = "text" in piece ? toPathText(piece.text) : readTexts(piece.tokens, reach);
      if (texts.length === 0 && "text" in piece && piece.text.includes("?")) return [];
      if (texts.length === 0) continue;
      const behind = "text" in piece && piece.text.includes("?") ? [] : pieces.slice(index + 1);
      const rest = readRest(behind, reach.at);
      // `/api/${["pets", id].join("/")}` holds more segments than its hole tells.
      const joined = behind.findIndex(
        (next) => "tokens" in next && next.tokens.some(({ text }) => JOINS.test(text)),
      );
      const isQuery = behind.slice(0, joined).some((next) => "text" in next && next.text.includes("?"));
      const others = joined < 0 || isQuery ? [] : readPieces(behind.slice(joined), reach);
      const own = texts.map(({ path, isRead, isPart }) => ({
        path: path + rest,
        // `PETS + "/" + id` was read as `PETS` where that stands, `"/api/pets/" + id` as a whole.
        isRead: isRead && ("text" in piece || !(rest.includes("/") || (rest !== "" && path.endsWith("/")))),
        isPart,
      }));
      return [...others, ...own];
    }
    return [];
  };

  const endsInPath = (pieces: readonly Piece[]) => {
    const last = pieces.flatMap((piece) => ("tokens" in piece ? [piece.tokens] : [])).at(-1) ?? [];
    return last.some((token) => isWord(token) && PATH_NAME.test(token.text));
  };

  /** The paths that a base nobody names gives a request whose own part is `rest`, `/${id}` or a bare `id`. */
  const guessFromBases = (
    pieces: readonly Piece[],
    rest: string,
    isRequest: boolean,
    at: number,
  ): string[] => {
    const [behind = isRequest && rest === PARAMETER_HOLE ? `/${rest}` : undefined] =
      /(?:\/\{=?\})+$/.exec(rest) ?? [];
    if (behind === undefined || !behind.includes(PARAMETER_HOLE) || endsInPath(pieces)) return [];
    if (JOINS.test(findDeclaration(s, at)?.name ?? "")) return [];
    return bases.map((base) => base + behind);
  };

  /**
   * What the expression `[start, end)` may request; `isRequest` for the first argument of an HTTP client, `isHelper` for
   * that of a function which may put more behind it.
   */
  return (
    start: number,
    end: number,
    { isRequest = false, isHelper = false }: { isRequest?: boolean; isHelper?: boolean } = {},
  ): Guess => {
    if (isReadList(start, end)) return { paths: [] };
    const isAdded = isPunctuation(s.tokens[start - 1], "=") && isPunctuation(s.tokens[start - 2], "+");
    const pieces = splitPieces(s.tokens.slice(start, end));
    // `url += "/" + id` goes on with what `url` holds.
    if (isAdded) pieces.unshift({ tokens: s.tokens.slice(start - 3, start - 2) });
    const texts = readPieces(pieces, { at: start, seen: new Set([start]), depth: 0 });
    if (texts.length > 0) {
      const paths = texts.flatMap(({ path, isRead, isPart }) => [
        ...(isRead ? [] : [path]),
        ...(isPart || (isHelper && !isRead) ? [`${path}/{}`, `${path}/{}/{}`] : []),
      ]);
      return { paths };
    }
    const rest = readRest(pieces, start);
    const paths = guessFromBases(pieces, rest, isRequest, start);
    if (paths.length > 0) return { paths };
    if (!rest.includes(PARAMETER_HOLE)) return { paths, isUnknown: true };
    return { paths, handedIn: endsInPath(pieces) ? "path" : "value" };
  };
}
