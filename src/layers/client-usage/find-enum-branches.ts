import { type Token, tokenize } from "../persisted-enums/tokenize.js";
import { escapeRegExp } from "../text.js";
import { isCommentStart, isPlainString } from "./read-typescript-client.js";

/** An enum that reaches clients as a plain string, and the property names (lower case) that carry it. */
export type BranchTarget = {
  enumName: string;
  properties: string[];
  /**
   * Names and values of the enum's members. Comparing the property to any other string literal is no branch
   * on the enum (`event.type === "set"`). Absent: every comparison counts.
   */
  values?: string[];
};

const EQUALITY_START = new Set(["=", "!"]);
const CHAIN_LINK = new Set([".", "?."]);
const RAW_BRANCH = /\bswitch\b|\bcase\b|[=!]==?|\bRecord\s*</;
const WORD_EDGE = "[A-Za-z0-9_$]";
/** Tokens that bind tighter than an equality: a string literal next to one is only part of an operand. */
const BINDS_AFTER = new Set(["+", "-", "*", "/", "%", "<", ">", ".", "?.", "[", "(", "in", "instanceof"]);
const BINDS_BEFORE = new Set(["+", "-", "*", "/", "%", "<", ">", "!", "~", "in", "instanceof", "typeof"]);

/** Words after which `[` opens an array literal or a pattern, not an index access. */
const BEFORE_ARRAY = new Set([
  ..."return typeof case do else in of new delete void throw yield await const let var default".split(" "),
]);

/** Matches any of the words as a whole identifier, `$` included. */
function createWordPattern(words: string[], flags: string): RegExp {
  const alternatives = words.map(escapeRegExp).join("|");
  return new RegExp(`(?<!${WORD_EDGE})(?:${alternatives})(?!${WORD_EDGE})`, flags);
}

function isText(token: Token | undefined, text: string): boolean {
  return token?.kind === "punctuation" && token.text === text;
}

/** The index of the token closing the bracket opened at `open`, or the last index when unbalanced. */
function findClose(tokens: Token[], open: number, opening: string, closing: string): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    if (isText(tokens[index], opening)) depth++;
    else if (isText(tokens[index], closing) && --depth === 0) return index;
  }
  return tokens.length - 1;
}

/** The index of the token opening the bracket closed at `close`, or -1 when unbalanced. */
function findOpen(tokens: Token[], close: number, opening: string, closing: string): number {
  let depth = 0;
  for (let index = close; index >= 0; index--) {
    if (isText(tokens[index], closing)) depth++;
    else if (isText(tokens[index], opening) && --depth === 0) return index;
  }
  return -1;
}

/** `!`, `as` and `satisfies` after a value: TypeScript casts that leave the value as it is. */
function isCast(token: Token | undefined): boolean {
  return isText(token, "!") || (token?.kind === "identifier" && ["as", "satisfies"].includes(token.text));
}

/**
 * Lines of a TypeScript client source that branch on an exposed enum: a `switch` over the property
 * or the enum, an equality with an operand chain ending in the property or naming the enum,
 * `case Enum.X`, `Record<Enum, ...>`, `[key in Enum]` or an index access `[x.property]`. A cast
 * (`x.property as Kind`, `x.property!`), parentheses, a call around the chain (`String(x.property)`) and a
 * call without arguments on it (`x.property.toLowerCase()`) leave the operand what it is. With the enum's
 * `values` known, an equality whose other operand is a string or number literal naming no member, and a `switch` over
 * the property whose `case` labels are all such literals, are no branches; identifiers, template literals
 * with holes and anything else the scanner cannot read still count.
 *
 * A raw-text safety net adds every line (comments excluded) that holds a branch-looking construct
 * and the property or enum word where the tokenizer saw no such identifier, so a scanner miss
 * reads as a branch, never as "does not branch".
 */
export function findEnumBranches(text: string, target: BranchTarget): number[] {
  const comments: [number, number][] = [];
  const tokens = tokenize(text, "typescript", (start, end) => {
    if (isCommentStart(text, start)) comments.push([start, end]);
  });
  const properties = new Set(target.properties.map((property) => property.toLowerCase()));
  const isProperty = (token: Token | undefined) =>
    token?.kind === "identifier" && properties.has(token.text.toLowerCase());
  const isEnum = (token: Token | undefined) => token?.kind === "identifier" && token.text === target.enumName;
  const isWatched = (token: Token | undefined) => isProperty(token) || isEnum(token);
  const values = target.values && new Set(target.values.map((value) => value.toLowerCase()));
  const binds = (token: Token | undefined, binding: Set<string>) =>
    token !== undefined && token.kind !== "string" && binding.has(token.text);
  /** A string literal, holes excluded, or a number that names no member of the enum. */
  const isForeign = (token: Token | undefined) =>
    values !== undefined &&
    (token?.kind === "string" || token?.kind === "number") &&
    token.isInterpolated !== true &&
    !values.has(token.text.toLowerCase());
  /** The right operand of an equality starting at `start` is a foreign string literal and nothing more. */
  const isForeignAfter = (start: number) =>
    isForeign(tokens[start]) && !binds(tokens[start + 1], BINDS_AFTER);
  /** The left operand of an equality ending at `end` is a foreign string literal and nothing more. */
  const isForeignBefore = (end: number) => isForeign(tokens[end]) && !binds(tokens[end - 1], BINDS_BEFORE);
  /** The body of a `switch` over the property has `case` labels, and each is a foreign string literal. */
  const hasForeignCases = (head: Token[], bodyOpen: number) => {
    if (values === undefined || head.some(isEnum) || !isText(tokens[bodyOpen], "{")) return false;
    const labels = tokens
      .slice(bodyOpen + 1, findClose(tokens, bodyOpen, "{", "}"))
      .flatMap((token, offset) =>
        token.kind === "identifier" && token.text === "case" ? [bodyOpen + offset + 2] : [],
      );
    return (
      labels.length > 0 && labels.every((label) => isForeign(tokens[label]) && isText(tokens[label + 1], ":"))
    );
  };
  const lines = new Set<number>();

  /** Tokens of the `a?.b.c` chain that ends at `end` (inclusive), walking backwards. */
  const chainBefore = (end: number): Token[] => {
    const chain: Token[] = [];
    let index = end;
    while (tokens[index]?.kind === "identifier") {
      chain.push(tokens[index] as Token);
      if (!CHAIN_LINK.has(tokens[index - 1]?.text ?? "") || tokens[index - 1]?.kind !== "punctuation") break;
      index -= 2;
    }
    return chain.reverse();
  };
  /** Tokens of the chain that starts at `start`, walking forwards. */
  const chainAfter = (start: number): Token[] => {
    const chain: Token[] = [];
    let index = start;
    while (tokens[index]?.kind === "identifier") {
      chain.push(tokens[index] as Token);
      if (!CHAIN_LINK.has(tokens[index + 1]?.text ?? "") || tokens[index + 1]?.kind !== "punctuation") break;
      index += 2;
    }
    return chain;
  };
  const isBranchOperand = (chain: Token[]) => isProperty(chain.at(-1)) || chain.some(isEnum);
  /** The chain a bracket pair wraps, alone or followed by a cast: `(x.type)`, `[x.type as Kind]`, `f(x.type!)`. */
  const chainInside = (open: number, close: number): Token[] => {
    const chain = chainAfter(open + 1);
    const next = open + chain.length * 2;
    return chain.length > 0 && (next === close || isCast(tokens[next])) ? chain : [];
  };
  /** The chain of the operand that ends at `end` (inclusive), through parentheses, a call and a cast. */
  const operandBefore = (end: number): Token[] => {
    const token = tokens[end];
    if (isText(token, ")")) {
      const open = findOpen(tokens, end, "(", ")");
      if (open < 0) return [];
      // `x.type.toLowerCase()`: the call is made on the chain before the method name.
      const isMethodCall =
        tokens[open - 1]?.kind === "identifier" && CHAIN_LINK.has(tokens[open - 2]?.text ?? "");
      if (open + 1 === end) return isMethodCall ? chainBefore(open - 3) : [];
      return chainInside(open, end);
    }
    const isCastType =
      token?.kind === "identifier" && isCast(tokens[end - 1]) && !isText(tokens[end - 1], "!");
    return chainBefore(isCastType ? end - 2 : end);
  };
  /** The chain of the operand that starts at `start`, through parentheses and a call. */
  const operandAfter = (start: number): Token[] => {
    if (isText(tokens[start], "(")) return chainInside(start, findClose(tokens, start, "(", ")"));
    const chain = chainAfter(start);
    const next = start + chain.length * 2 - 1;
    if (chain.length === 0 || !isText(tokens[next], "(")) return chain;
    const close = findClose(tokens, next, "(", ")");
    // `x.type.toLowerCase()` is a call on the chain before the method name, `String(x.type)` one around it.
    return close === next + 1 ? chain.slice(0, -1) : chainInside(next, close);
  };

  /** Whether a `[` after the token reads an element of it; elsewhere it opens an array (`useEffect(f, [x.type])`). */
  const isIndexed = (token: Token | undefined) =>
    token?.kind === "identifier"
      ? !BEFORE_ARRAY.has(token.text)
      : token?.kind === "string" || [")", "]", "}", "?.", "!"].includes(token?.text ?? "");

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] as Token;
    const next = tokens[index + 1];
    if (token.kind === "identifier" && token.text === "switch" && isText(next, "(")) {
      const close = findClose(tokens, index + 1, "(", ")");
      const head = tokens.slice(index + 2, close);
      if (head.some(isWatched) && !hasForeignCases(head, close + 1)) lines.add(token.line);
    } else if (token.kind === "identifier" && token.text === "case" && isEnum(next)) {
      lines.add(token.line);
    } else if (token.kind === "identifier" && token.text === "in" && isEnum(next)) {
      lines.add(token.line);
    } else if (token.kind === "identifier" && token.text === "Record" && isText(next, "<")) {
      const close = findClose(tokens, index + 1, "<", ">");
      const firstArgument: Token[] = [];
      let depth = 0;
      for (const item of tokens.slice(index + 2, close)) {
        if (item.kind === "punctuation" && "<([{".includes(item.text)) depth++;
        if (item.kind === "punctuation" && ">)]}".includes(item.text)) depth--;
        if (depth === 0 && isText(item, ",")) break;
        firstArgument.push(item);
      }
      const isKeyedByEnum = firstArgument.some(
        (item) => isWatched(item) || (item.kind === "string" && properties.has(item.text.toLowerCase())),
      );
      if (isKeyedByEnum) lines.add(token.line);
    } else if (isText(token, "[") && isIndexed(tokens[index - 1])) {
      const inside = chainInside(index, findClose(tokens, index, "[", "]"));
      if (isProperty(inside.at(-1))) lines.add(token.line);
    } else if (
      token.kind === "punctuation" &&
      EQUALITY_START.has(token.text) &&
      isText(next, "=") &&
      !(token.text === "=" && ["=", "!", "<", ">"].includes(tokens[index - 1]?.text ?? ""))
    ) {
      const end = isText(tokens[index + 2], "=") ? index + 2 : index + 1;
      const isLeftBranch = isBranchOperand(operandBefore(index - 1)) && !isForeignAfter(end + 1);
      const isRightBranch = isBranchOperand(operandAfter(end + 1)) && !isForeignBefore(index - 1);
      if (isLeftBranch || isRightBranch) {
        lines.add(token.line);
      }
      index = end;
    }
  }

  for (const line of findUnparsedLines(text, { tokens, comments, target })) lines.add(line);
  return [...lines].sort((a, b) => a - b);
}

type RawScan = { tokens: Token[]; comments: [number, number][]; target: BranchTarget };

/**
 * Branch-looking lines where the property or enum word occurs more often in the text than the
 * tokenizer read it as an identifier or inside a one-line string literal: inside a template literal,
 * or after a literal it lost.
 */
function findUnparsedLines(text: string, { tokens, comments, target }: RawScan): number[] {
  const parts: string[] = [];
  let offset = 0;
  for (const [start, end] of comments) {
    parts.push(text.slice(offset, start), text.slice(start, end).replace(/[^\n]/g, " "));
    offset = end;
  }
  parts.push(text.slice(offset));
  const code = parts.join("");
  const words = createWordPattern([...target.properties, target.enumName], "gi");
  const property = createWordPattern(target.properties, "i").source;
  const branch = new RegExp(`${RAW_BRANCH.source}|\\[[^\\]\\n]*\\.\\s*${property}\\s*\\]`, "i");
  const watched = new Set([...target.properties, target.enumName].map((word) => word.toLowerCase()));
  const readAsCode = new Map<number, number>();
  const count = (line: number, occurrences: number) =>
    readAsCode.set(line, (readAsCode.get(line) ?? 0) + occurrences);
  for (const token of tokens) {
    if (token.kind === "identifier" && watched.has(token.text.toLowerCase())) count(token.line, 1);
    // A one-line string literal is never the property, whatever its text holds (`'content-type'`).
    if (isPlainString(token) && !token.text.includes("\n")) {
      count(token.line, token.text.match(words)?.length ?? 0);
    }
  }
  const lines: number[] = [];
  code.split("\n").forEach((line, position) => {
    const number = position + 1;
    const occurrences = line.match(words)?.length ?? 0;
    if (occurrences > (readAsCode.get(number) ?? 0) && branch.test(line)) lines.push(number);
  });
  return lines;
}
