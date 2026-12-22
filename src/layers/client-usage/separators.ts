import type { Token } from "../persisted-enums/tokenize.js";
import { type Declaration, findDeclaration, findListEnd, readCalleeName } from "./declarations.js";
import { HTTP_METHODS } from "./paths.js";
import { isPunctuation, type Scan } from "./type-shape.js";

/** Methods whose argument is only looked for in a text and ends up in no URL. */
const SEARCHES = new Set(["startsWith", "endsWith", "includes", "indexOf", "lastIndexOf", "split"]);
const METHODS: ReadonlySet<string> = new Set(HTTP_METHODS);
const REPLACES = new Set(["replace", "replaceAll"]);
/** Slashes and a scheme without a host: `/`, `://`, `https://`. */
const NO_PATH = /^(?:[a-z][a-z\d+.-]*)?:?\/+$/i;

type Source = {
  s: Scan;
  /** Indexes of the strings that operations were read from. */
  read: ReadonlySet<number>;
  /** Whether the value of an expression at `index` comes from a parameter of a function around it. */
  isParameter(index: number, expression: readonly Token[]): boolean;
};

/** The name of the method that takes the string at `index` as one whole argument: `split` of `url.split("/")`. */
function findMethod(s: Scan, index: number): string | undefined {
  const open = s.paren[index] ?? -1;
  const isWhole =
    (index === open + 1 || isPunctuation(s.tokens[index - 1], ",")) &&
    [",", ")"].some((end) => isPunctuation(s.tokens[index + 1], end));
  const isMethod = isPunctuation(s.tokens[open - 2], ".") || isPunctuation(s.tokens[open - 2], "?.");
  return open >= 0 && isWhole && isMethod ? readCalleeName(s, open) : undefined;
}

/** Whether the bare `/` at `index` stands in front of a parameter: `"/" + path`, `[base, path].join("/")`. */
function joinsParameter({ s, isParameter }: Source, index: number): boolean {
  const { tokens, match } = s;
  if (isPunctuation(tokens[index + 1], "+")) {
    let end = index + 2;
    while (tokens[end]?.kind === "identifier" || isPunctuation(tokens[end], ".")) end++;
    return end > index + 2 && isParameter(index, tokens.slice(index + 2, end));
  }
  const close = (s.paren[index] ?? -1) - 3;
  const open = isPunctuation(tokens[close], "]") ? (match[close] ?? -1) : -1;
  if (findMethod(s, index) !== "join" || open < 0) return false;
  const items = tokens.slice(open + 1, close);
  let last = open + 1;
  for (let end = findListEnd(s, last, close); end < close; end = findListEnd(s, last, close)) last = end + 1;
  return items.every(({ kind }) => kind !== "string") && isParameter(open, tokens.slice(last, close));
}

/** Whether the name at `index` only leaves the file: `export { request }`, `export default request`. */
function isExported({ tokens, block }: Scan, index: number): boolean {
  const isInList = isPunctuation(tokens[index + 1], ",") || isPunctuation(tokens[index + 1], "}");
  if (isInList) return tokens[(block[index] ?? -1) - 1]?.text === "export";
  return tokens[index - 1]?.text === "default" && !isPunctuation(tokens[index + 1], "(");
}

/**
 * Whether every call of the function, itself or through functions that pass on their own parameter, writes a path that
 * was read. A call that gives anything else (`send("pets")`) may request a path nobody read.
 */
function getsReadPaths(source: Source, { name, nameIndex, end }: Declaration, seen: Set<string>): boolean {
  const { s, read, isParameter } = source;
  if (seen.has(name)) return false;
  seen.add(name);
  let isCalled = false;
  for (const [index, token] of s.tokens.entries()) {
    if (token.holes?.some((hole) => hole.split(/[^\w$]+/).includes(name))) return false;
    if (token.kind !== "identifier" || token.text !== name || (index >= nameIndex && index <= end)) continue;
    if (isExported(s, index)) continue;
    let open = index + 1;
    while (open < s.tokens.length && !isPunctuation(s.tokens[open], "(")) open++;
    const close = s.match[open] ?? -1;
    if (close < 0 || readCalleeName(s, open) !== name) return false;
    let hasPath = false;
    for (let from = open + 1; from < close; ) {
      const until = findListEnd(s, from, close);
      const [first] = s.tokens.slice(from, until);
      if (first?.kind === "string" && !read.has(from) && !METHODS.has(first.text.toLowerCase())) return false;
      for (let at = from; at < until; at++) hasPath ||= read.has(at);
      from = until + 1;
    }
    if (!hasPath) {
      const isPassedOn = isParameter(index, s.tokens.slice(open + 1, close));
      const caller = isPassedOn ? findDeclaration(s, index) : undefined;
      if (caller === undefined || !getsReadPaths(source, caller, seen)) return false;
    }
    isCalled = true;
  }
  return isCalled;
}

/**
 * Whether the string at `index`, which holds a `/` and was read as no path, is known to be none: a text that the code
 * looks for (`path.startsWith("/")`), a scheme it replaces, or the `/` in front of a path that its callers write out.
 */
export function isSeparator(source: Source, index: number): boolean {
  const { s } = source;
  const { text } = s.tokens[index] as Token;
  const method = findMethod(s, index);
  if (method !== undefined && SEARCHES.has(method)) return true;
  if (method !== undefined && REPLACES.has(method)) {
    const isPutIn = isPunctuation(s.tokens[index - 1], ",");
    if (!isPutIn) return NO_PATH.test(text);
    const [searched, pattern] = [s.tokens[index - 2], s.tokens[index - 2]?.regexAfter];
    // A `/` put in for anything but slashes makes a path: `"pets-1".replace("-", "/")`.
    const isForSlashes =
      pattern === undefined
        ? searched?.kind === "string" && NO_PATH.test(searched.text)
        : isSlashPattern(pattern);
    if (!isForSlashes || !NO_PATH.test(text.replace(/\$[\d&]/g, ""))) return false;
    // `path.replace(/^\/?/, "/")` puts a slash in front of a path that has none.
    return !/\/[?*]/.test(pattern ?? "") || hasReadCallers(source, index);
  }
  return text === "/" && joinsParameter(source, index) && hasReadCallers(source, index);
}

/** Whether a pattern finds slashes, and what stands around them only by a sign: `\/+`, `^\/`, `([^:])\/{2,}`, `[/]+$`. */
const isSlashPattern = (pattern: string) =>
  pattern.includes("/") && /^[\\/^$+*?()[\]<!:=|]*$/.test(pattern.replace(/\{\d{1,4},?\d{0,4}\}/g, ""));

function hasReadCallers(source: Source, index: number): boolean {
  const helper = findDeclaration(source.s, index);
  return helper !== undefined && getsReadPaths(source, helper, new Set());
}
