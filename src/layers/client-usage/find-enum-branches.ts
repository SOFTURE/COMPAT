import { type Token, tokenize } from "../persisted-enums/tokenize.js";
import { escapeRegExp } from "../text.js";
import { isCommentStart, isPlainString, scanTokens } from "./read-typescript-client.js";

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

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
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

/** A member as a naming policy may write it on the wire: `TermsChange`, `terms_change` and `TERMS-CHANGE` are one. */
const toComparable = (value: string) => value.replace(/[_-]/g, "").toLowerCase();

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

/** Words that join two operands or modify one; any other two operands next to each other are two expressions. */
const OPERAND_WORDS = new Set("typeof await new void as satisfies keyof readonly in instanceof".split(" "));
/** Punctuation inside one operand of an equality; everything else ends it. */
const OPERAND_PUNCTUATION = new Set([".", "?.", "!", "+", "-", "*", "/", "%"]);

const OPENING = new Set(["(", "[", "{"]);
const CLOSING = new Set([")", "]", "}"]);

const isPunctuationOf = (token: Token | undefined, set: Set<string>) =>
  token?.kind === "punctuation" && set.has(token.text);

/** Whether the token ends a value, so that another value after it starts a new expression. */
const isValueEnd = (token: Token | undefined) =>
  token !== undefined &&
  (token.kind === "punctuation" ? CLOSING.has(token.text) : !OPERAND_WORDS.has(token.text));

/** Tokens `[start, end)`. */
type Range = { start: number; end: number };

/** The operand of an equality that ends before `end`: brackets as a whole, up to a weaker operator or a statement. */
function readOperandBefore(tokens: Token[], match: Int32Array, end: number): Range {
  let start = end;
  while (start > 0) {
    const token = tokens[start - 1] as Token;
    const next = tokens[start];
    const isNextValue = start < end && next?.kind !== "punctuation" && !OPERAND_WORDS.has(next?.text ?? "");
    if (token.kind === "punctuation") {
      if (CLOSING.has(token.text)) {
        const open = match[start - 1] ?? -1;
        // `if (a) b === c` and `} b === c`: the bracket closed something before the operand.
        if (open < 0 || isNextValue || (token.text === "}" && start < end)) break;
        start = open;
        continue;
      }
      if (!OPERAND_PUNCTUATION.has(token.text)) break;
    } else if (!OPERAND_WORDS.has(token.text) && isNextValue) break;
    start--;
  }
  return { start, end };
}

/** The operand of an equality that starts at `start`, as `readOperandBefore`. */
function readOperandAfter(tokens: Token[], match: Int32Array, start: number): Range {
  let end = start;
  while (end < tokens.length) {
    const token = tokens[end] as Token;
    const isAfterValue = end > start && isValueEnd(tokens[end - 1]);
    if (token.kind === "punctuation") {
      if (OPENING.has(token.text)) {
        const close = match[end] ?? -1;
        if (close < 0 || (token.text === "{" && isAfterValue)) break;
        end = close + 1;
        continue;
      }
      if (!OPERAND_PUNCTUATION.has(token.text)) break;
    } else if (!OPERAND_WORDS.has(token.text) && isAfterValue) break;
    end++;
  }
  return { start, end };
}

/**
 * Lines of a TypeScript client source that branch on an exposed enum: a `switch` over the property
 * or the enum, an equality with an operand that reads the property or names the enum,
 * `case Enum.X`, `Record<Enum, ...>`, `[key in Enum]` or an index access `[x.property]`. Whatever stands around the
 * property in the operand or the index (a cast, parentheses, a call, a fallback) leaves it a branch, unless a member
 * is read from it at the end (`x.property.length`, `load(x.property).id`). With the enum's
 * `values` known, an equality whose other operand is a string or number literal naming no member, and a `switch` over
 * the property whose `case` labels are all such literals, are no branches; identifiers, template literals
 * with holes and anything else the scanner cannot read still count.
 *
 * A raw-text safety net adds every line (comments excluded) that holds a branch-looking construct
 * and the property or enum word where the tokenizer saw no such identifier, so a scanner miss
 * reads as a branch, never as "does not branch". In a file that is no script (`.vue`, `.html`), the value of an
 * attribute is code too.
 */
export function findEnumBranches(text: string, target: BranchTarget, path = "source.ts"): number[] {
  const comments: [number, number][] = [];
  const tokens = tokenize(text, "typescript", (start, end) => {
    if (isCommentStart(text, start)) comments.push([start, end]);
  });
  const properties = new Set(target.properties.map((property) => property.toLowerCase()));
  const isProperty = (token: Token | undefined) =>
    token?.kind === "identifier" && properties.has(token.text.toLowerCase());
  const isEnum = (token: Token | undefined) => token?.kind === "identifier" && token.text === target.enumName;
  const isWatched = (token: Token | undefined) => isProperty(token) || isEnum(token);
  const values = target.values && new Set(target.values.map(toComparable));
  const binds = (token: Token | undefined, binding: Set<string>) =>
    token !== undefined && token.kind !== "string" && binding.has(token.text);
  /** A string literal, holes excluded, or a number that names no member of the enum. */
  const isForeign = (token: Token | undefined) =>
    values !== undefined &&
    (token?.kind === "string" || token?.kind === "number") &&
    token.isInterpolated !== true &&
    !values.has(toComparable(token.text));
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
  const { match } = scanTokens(tokens);

  /** `order["status"]`: the property read by its name. */
  const isElementAccess = (index: number) =>
    tokens[index]?.kind === "string" &&
    properties.has((tokens[index] as Token).text.toLowerCase()) &&
    isText(tokens[index - 1], "[") &&
    isText(tokens[index + 1], "]") &&
    isIndexed(tokens[index - 2]);

  /**
   * Whether the value of the range may still be the property read at `index`. It is something else when a member is
   * read from it, or from a bracket around it, on the way out (`x.type.length`, `load(x.type).id`). A method call
   * (`x.type.toLowerCase()`) and a call, a cast or a fallback around it may all give the property back.
   */
  const reachesResult = (index: number, range: Range): boolean => {
    let cursor = index + 1;
    for (;;) {
      while (isText(tokens[cursor], "!")) cursor++;
      if (isPunctuationOf(tokens[cursor], CHAIN_LINK) && tokens[cursor + 1]?.kind === "identifier") {
        if (!isText(tokens[cursor + 2], "(")) return false;
        cursor = (match[cursor + 2] ?? -1) + 1;
        if (cursor === 0) return true;
        continue;
      }
      // To the bracket around the property, inside the range.
      while (cursor < range.end && !isPunctuationOf(tokens[cursor], CLOSING)) {
        const close = isPunctuationOf(tokens[cursor], OPENING) ? (match[cursor] ?? -1) : -1;
        cursor = close > cursor ? close + 1 : cursor + 1;
      }
      if (cursor >= range.end) return true;
      cursor++;
    }
  };

  /** Whether the range reads the property, or for `withEnum` names the enum, and its value may still be that. */
  const mayBeProperty = (range: Range, withEnum: boolean): boolean => {
    for (let index = range.start; index < range.end; index++) {
      const token = tokens[index] as Token;
      if (withEnum && isEnum(token)) {
        let member = index;
        while (isPunctuationOf(tokens[member + 1], CHAIN_LINK)) member += 2;
        if (reachesResult(member, range)) return true;
      }
      const isElement = index - 1 > range.start && isElementAccess(index);
      if (!isElement && !isProperty(token)) continue;
      // `{ type: "a" }` names a key and `type(...)` calls a function; neither reads the property.
      const next = tokens[index + 1];
      if (!isElement && (isText(next, "(") || (isText(next, ":") && isKey(index)))) continue;
      if (reachesResult(index, range)) return true;
    }
    return false;
  };
  const isKey = (index: number) => isText(tokens[index - 1], "{") || isText(tokens[index - 1], ",");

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
      const close = match[index] ?? -1;
      const inside = { start: index + 1, end: close < 0 ? tokens.length : close };
      if (mayBeProperty(inside, false)) lines.add(token.line);
    } else if (
      token.kind === "punctuation" &&
      EQUALITY_START.has(token.text) &&
      isText(next, "=") &&
      !(token.text === "=" && ["=", "!", "<", ">"].includes(tokens[index - 1]?.text ?? ""))
    ) {
      const end = isText(tokens[index + 2], "=") ? index + 2 : index + 1;
      const left = readOperandBefore(tokens, match, index);
      const right = readOperandAfter(tokens, match, end + 1);
      const isLeftBranch = mayBeProperty(left, true) && !isForeignAfter(end + 1);
      const isRightBranch = mayBeProperty(right, true) && !isForeignBefore(index - 1);
      if (isLeftBranch || isRightBranch) {
        lines.add(token.line);
      }
      index = end;
    }
  }

  if (!SCRIPT_FILE.test(path)) for (const line of findTemplateBranches(tokens, target)) lines.add(line);
  for (const line of findUnparsedLines(text, { tokens, comments, target })) lines.add(line);
  return [...lines].sort((a, b) => a - b);
}

/**
 * Lines of a template with an attribute that branches: `v-if="order.status === 'Shipped'"`,
 * `:class="colors[order.status]"`, `[ngSwitch]="order.status"`. A value with brackets the raw-text net reads.
 */
function findTemplateBranches(tokens: Token[], target: BranchTarget): number[] {
  const word = createWordPattern([...target.properties, target.enumName], "i");
  return tokens.flatMap((token, index) => {
    if (token.kind !== "string" || !word.test(token.text)) return [];
    const isSwitch = tokens.slice(Math.max(0, index - 3), index).some(({ text }) => text === "ngSwitch");
    return isSwitch || findEnumBranches(token.text, target).length > 0 ? [token.line] : [];
  });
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
