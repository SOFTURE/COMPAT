import type { Token } from "../persisted-enums/tokenize.js";
import { countClosedAngles, isPunctuation, type Scan } from "./type-shape.js";

export const OPENERS: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
export const MEMBER_MODIFIERS = new Set([
  "public",
  "private",
  "protected",
  "readonly",
  "static",
  "declare",
  "abstract",
  "override",
]);
/** Words before a `(` that opens no parameter list of a function the reader may name. */
const NOT_A_DECLARATION = new Set(["if", "for", "while", "switch", "catch", "with", "return", "constructor"]);

/** Skips a generic argument list that ends at `close` (a `>` or `>>`), returning the index of its `<`. */
export function skipGenericBackwards(tokens: Token[], close: number): number {
  let depth = 0;
  for (let index = close; index >= 0; index--) {
    depth += countClosedAngles(tokens[index]);
    if (isPunctuation(tokens[index], "<") && --depth === 0) return index;
  }
  return -1;
}

/** The name called by the `(` at `open`, before its type arguments: `get` of `this.http.get<T>(`. */
export function readCalleeName(s: Scan, open: number): string | undefined {
  let callee = open - 1;
  if (countClosedAngles(s.tokens[callee]) > 0) callee = skipGenericBackwards(s.tokens, callee) - 1;
  const token = s.tokens[callee];
  return token?.kind === "identifier" ? token.text : undefined;
}

export type Declaration = {
  name: string;
  nameIndex: number;
  paramsOpen: number;
  paramsClose: number;
  end: number;
};

/** Tokens after which `{` opens an object type, not a function body: `(): { a: string } {`. */
const TYPE_CONTINUES = new Set([":", "|", "&", "<", ",", "=>"]);
/** Tokens that end an expression, so a `:` before them was no return type: `c ? f(x) : y;`. */
const EXPRESSION_END = new Set([";", ",", ")", "]", "}", "="]);

/**
 * The index that ends the body of the function whose parameter list closes at `close`: the closing brace of
 * `(...) {`, `(...): T {` and `(...) => {`, or the end of the expression of `(...) => value`. -1 when the
 * parentheses are no function's, such as a call followed by the `:` of a conditional.
 */
export function findBodyEnd(s: Scan, close: number): number {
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
export function findDeclaration(s: Scan, index: number): Declaration | undefined {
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

export type Parameter = { name: string; isOptional: boolean; typeTokens: Token[] };

/** Splits `(a: string, body?: Foo | undefined, ...)` into parameters. */
export function readParameters(s: Scan, open: number, close: number): Parameter[] {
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
export function findListEnd(s: Scan, start: number, close: number): number {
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

/** Index after an expression starting at `start`: a `,` or `;` at its depth, an unmatched closer, or a new statement line. */
export function findExpressionEnd(s: Scan, start: number): number {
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

/** The `=` of a declaration whose name ends before `start`, past an optional type annotation; -1 when none. */
export function findInitializer({ tokens, match }: Scan, start: number): number {
  if (isPunctuation(tokens[start], "=")) return start;
  if (!isPunctuation(tokens[start], ":")) return -1;
  for (let index = start + 1; index < tokens.length; index++) {
    const token = tokens[index] as Token;
    if (token.kind === "punctuation" && OPENERS[token.text] !== undefined) {
      index = Math.max(index, match[index] ?? index);
      continue;
    }
    if (isPunctuation(token, "=") && !isPunctuation(tokens[index + 1], ">")) return index;
    if (isPunctuation(token, ";")) return -1;
  }
  return -1;
}

/** Tokens a type annotation may hold besides names, literals and brackets. */
const TYPE_PUNCTUATION = new Set([".", "|", "&", "=>", "-", "?"]);

/**
 * The index of the name that the `=` at `equals` gives a value: `url` of `url = ...`, `let url = ...` and
 * `let url: string = ...`; `undefined` for a member (`this.url = ...`) and a pattern.
 */
export function findBoundName({ tokens, match }: Scan, equals: number): number | undefined {
  const name = tokens[equals - 1];
  const isName = name?.kind === "identifier";
  const before = tokens[equals - 2];
  const isTyped =
    before?.kind === "punctuation" && (before.text === ":" || TYPE_PUNCTUATION.has(before.text));
  if (isName && !isTyped) return equals - 1;
  if (isName && (before?.text === "." || before?.text === "?.")) {
    // `this.url = ...`, but `let at: moment.Moment = ...` ends with a type too.
    if (!isPunctuation(tokens[equals - 4], ":")) return undefined;
  }
  for (let cursor = equals - 1; cursor > 0; cursor--) {
    const token = tokens[cursor] as Token;
    if (token.kind !== "punctuation" || TYPE_PUNCTUATION.has(token.text)) continue;
    if (token.text === ":") {
      const at = ["!", "?"].some((mark) => isPunctuation(tokens[cursor - 1], mark)) ? cursor - 2 : cursor - 1;
      return tokens[at]?.kind === "identifier" ? at : undefined;
    }
    const open = countClosedAngles(token) > 0 ? skipGenericBackwards(tokens, cursor) : (match[cursor] ?? -1);
    if (open < 0 || open >= cursor) return undefined;
    cursor = open;
  }
  return undefined;
}
