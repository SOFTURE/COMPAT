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
const DECLARES_VARIABLE = new Set(["const", "let", "var"]);
/** Words before a `(` that opens no parameter list, although a block follows it. */
export const CONTROL_WORDS = new Set(["if", "for", "while", "switch", "with"]);
/** Words that name no function in front of its parameters. */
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
  /** For a member of an object literal, what a use of the object needs. */
  member?: ObjectMember;
  paramsOpen: number;
  paramsClose: number;
  end: number;
};

/** An object literal that holds client functions: `client = { listPets() { ... } }`. */
export type ObjectMember = {
  /** The index of its `{`. */
  object: number;
  /**
   * The names on the way to the object: the variable or the function that returns it, and the keys around it. Code
   * that gets the whole object, and may call a member without naming it, has to name each of them.
   */
  containers: string[];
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
 * The innermost function around `index` whose name every caller has to write: a function or a variable declared in
 * a statement, a method or a field of a class, or a member of an object the client hands out. A function without
 * such a name (an option of a call, a callback, a named function expression, `exports.x = ...`) belongs to the one
 * around it; `undefined` when there is none.
 */
export function findDeclaration(s: Scan, index: number): Declaration | undefined {
  for (const { open, close, end } of findFunctions(s, index)) {
    const name = readSureName(s, open);
    if (name !== undefined) return { ...name, paramsOpen: open, paramsClose: close, end };
  }
  return undefined;
}

/** The parameter lists of the functions whose body holds `index`, innermost first. */
function* findFunctions(s: Scan, index: number): Generator<{ open: number; close: number; end: number }> {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const open = s.match[cursor] ?? -1;
    if (open < 0 || open > cursor) continue;
    // What is closed before `index` does not hold it, but parentheses may be the parameters of what does.
    if (isPunctuation(s.tokens[cursor], ")") && !CONTROL_WORDS.has(s.tokens[open - 1]?.text ?? "")) {
      const end = findBodyEnd(s, cursor);
      if (end >= index) yield { open, close: cursor, end };
    }
    cursor = open;
  }
}

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);

/** The name of the function whose parameters open at `open`, when nothing calls it without writing the name. */
function readSureName(s: Scan, open: number): Pick<Declaration, "name" | "nameIndex" | "member"> | undefined {
  const { tokens } = s;
  let cursor = open - 1;
  if (countClosedAngles(tokens[cursor]) > 0) cursor = skipGenericBackwards(tokens, cursor) - 1;
  const named = isWord(tokens[cursor]) && !["async", "function"].includes(tokens[cursor]?.text ?? "");
  const nameIndex = cursor;
  if (named) {
    if (NOT_A_DECLARATION.has(tokens[nameIndex]?.text ?? "")) return undefined;
    cursor--;
  }
  if (isPunctuation(tokens[cursor], "*")) cursor--;
  const isFunction = isWord(tokens[cursor], "function");
  if (isFunction) cursor--;
  if (isWord(tokens[cursor], "async")) cursor--;
  if (named && isFunction && isStatementEnd(tokens, cursor)) {
    // Another file may import a default export under any name.
    return isWord(tokens[cursor], "default") ? undefined : toName(s, nameIndex);
  }
  if (named && !isFunction) return readMethod(s, nameIndex, cursor);
  if (isPunctuation(tokens[cursor], "=")) return readBinding(s, cursor);
  if (isPunctuation(tokens[cursor], ":")) return readMethod(s, cursor - 1, cursor - 2);
  return undefined;
}

const toName = (s: Scan, nameIndex: number) => ({ name: (s.tokens[nameIndex] as Token).text, nameIndex });

/** Words an expression goes on after, so a `function` behind one is an expression. */
const EXPRESSION_WORDS = new Set(
  "return yield await typeof void delete new in of instanceof throw case extends else do".split(" "),
);

/** Whether a statement starts behind the token at `index`. */
function isStatementEnd(tokens: Token[], index: number): boolean {
  const token = tokens[index];
  if (token === undefined || token.kind === "string" || token.kind === "number") return true;
  if (token.kind === "punctuation") return [";", "{", "}", ")", "]"].includes(token.text);
  return !EXPRESSION_WORDS.has(token.text);
}

/** The variable or the class field that the `=` at `equals` gives the function. */
function readBinding(s: Scan, equals: number) {
  const nameIndex = findBoundName(s, equals);
  if (nameIndex === undefined) return undefined;
  const isVariable = DECLARES_VARIABLE.has(s.tokens[nameIndex - 1]?.text ?? "");
  return isVariable || isClassMember(s, nameIndex) ? toName(s, nameIndex) : undefined;
}

const isClassMember = (s: Scan, index: number) => {
  const open = s.block[index] ?? -1;
  return open >= 0 && s.paren[index] === s.paren[open] && isClassBody(s, open);
};

/** The method of a class or the member of an object called by the name at `nameIndex`, with `before` in front of it. */
function readMethod(s: Scan, nameIndex: number, before: number) {
  const { tokens } = s;
  if (!isWord(tokens[nameIndex])) return undefined;
  if (isClassMember(s, nameIndex)) return toName(s, nameIndex);
  const open = s.block[nameIndex] ?? -1;
  const isMember = before === open || isPunctuation(tokens[before], ",") || isAccessor(tokens, before, open);
  if (!isMember || open < 0 || s.paren[nameIndex] !== s.paren[open]) return undefined;
  const containers = findContainers(s, open);
  return containers && { ...toName(s, nameIndex), member: { object: open, containers } };
}

/** `get pets() { ... }` in an object literal. */
const isAccessor = (tokens: Token[], index: number, open: number) =>
  ["get", "set"].includes(tokens[index]?.text ?? "") &&
  (index - 1 === open || isPunctuation(tokens[index - 1], ","));

/** The first name of `findObjectPath` for `export default { ... }`, which another file imports under any name. */
export const DEFAULT_EXPORT = "export default";

/**
 * The names on the way to the object literal at `open`: `["client"]` for `const client = { ... }`, `["pets", "api"]` for
 * the object under `pets` in it, `["createClient"]` for what that function returns. `undefined` for an object that
 * goes elsewhere, such as the options of a call: whoever gets it calls its members by names of their own.
 */
const findContainers = (s: Scan, open: number): string[] | undefined =>
  findObjectPath(s, open, true)
    ?.filter((name) => name !== DEFAULT_EXPORT)
    .reverse();

/**
 * The way to the object literal at `open` from outside: `["api", "pets"]` for `const api = { pets: { ... } }`. For what
 * a member of an object returns, that is the way to that object, and only when `ofMembers` asks for it.
 */
export function findObjectPath(s: Scan, open: number, ofMembers = false): string[] | undefined {
  const { tokens } = s;
  const before = tokens[open - 1];
  if (isPunctuation(before, "=")) {
    const name = readBinding(s, open - 1);
    // An object in a variable of a function goes where that function sends it.
    if (name === undefined || (s.block[name.nameIndex] !== -1 && !isClassMember(s, name.nameIndex)))
      return undefined;
    return [name.name];
  }
  if (isPunctuation(before, ":")) {
    const key = tokens[open - 2];
    const outer = s.block[open - 2] ?? -1;
    if (key === undefined || key.kind === "punctuation" || outer < 0 || !isObjectLiteral(s, outer))
      return undefined;
    const around = s.paren[open] === s.paren[outer] ? findObjectPath(s, outer, ofMembers) : undefined;
    return around && [...around, key.text];
  }
  if (isWord(before, "default") && isWord(tokens[open - 2], "export")) return [DEFAULT_EXPORT];
  const isResult = isPunctuation(before, "(") && isPunctuation(tokens[open - 2], "=>");
  if (!isResult && !isWord(before, "return")) return undefined;
  const [around] = findFunctions(s, open);
  const name = around && readSureName(s, around.open);
  // Whoever gets the object around a member calls it by no name, and gets its result.
  if (name?.member !== undefined) return ofMembers ? [...name.member.containers].reverse() : undefined;
  return name && [name.name];
}

/** What stands before the `{` of an object literal; before the `{` of a block stands something else. */
const BEFORE_OBJECT = new Set(["(", ",", "[", "=", ":", "?", "|", "&"]);

export function isObjectLiteral(s: Scan, open: number): boolean {
  const before = s.tokens[open - 1];
  return before?.kind === "punctuation" ? BEFORE_OBJECT.has(before.text) : isWord(before, "return");
}

/** Whether the `{` at `open` starts the body of `class Name ... {`. */
export function isClassBody(s: Scan, open: number): boolean {
  for (let index = open - 1; index >= 0; index--) {
    const token = s.tokens[index] as Token;
    if (isWord(token, "class")) return true;
    if (token.kind !== "punctuation") continue;
    if (countClosedAngles(token) > 0) index = skipGenericBackwards(s.tokens, index);
    else if (token.text === ")") index = s.match[index] ?? -1;
    else if (token.text !== "," && token.text !== ".") return false;
  }
  return false;
}

export type Parameter = { name: string; position: number; isOptional: boolean; typeTokens: Token[] };

/** Splits `(a: string, body?: Foo | undefined, ...)` into parameters; a pattern (`{ id }: Args`) has no name to give. */
export function readParameters(s: Scan, open: number, close: number): Parameter[] {
  const parameters: Parameter[] = [];
  let index = open + 1;
  for (let position = 0; index < close; position++) {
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
        position,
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

/**
 * The `>` of the type arguments that open at `open` in front of a call (`api.get<unknown, Pet[]>(url)`), whose commas
 * end no expression; -1 when the `<` compares.
 */
function findTypeArgumentsEnd(s: Scan, open: number): number {
  if (s.tokens[open - 1]?.kind !== "identifier") return -1;
  let depth = 0;
  for (let index = open; index < s.tokens.length; index++) {
    const token = s.tokens[index] as Token;
    if (token.kind !== "punctuation") continue;
    if (OPENERS[token.text] !== undefined) index = Math.max(index, s.match[index] ?? index);
    else if ([";", ")", "}", "]"].includes(token.text)) return -1;
    else if (token.text === "<") depth++;
    else depth -= countClosedAngles(token);
    if (depth <= 0) return isPunctuation(s.tokens[index + 1], "(") ? index : -1;
  }
  return -1;
}

const STATEMENT_WORDS = new Set(
  "export import const let var function class return if for while switch throw try".split(" "),
);
const TYPE_DECLARATION_WORDS = new Set(["type", "interface", "enum", "declare", "abstract"]);

/** Whether the first token of a line starts a statement, whatever the line before it ended with. */
function isStatementStart(tokens: Token[], index: number): boolean {
  const { kind, text } = tokens[index] as Token;
  const before = tokens[index - 1];
  if (kind !== "identifier" || isPunctuation(before, ".") || isPunctuation(before, "?.")) return false;
  if (TYPE_DECLARATION_WORDS.has(text)) return isWord(tokens[index + 1]);
  // `const f = \n function () {}` and `=> \n class {}` go on; no other statement word may stand in an expression.
  const isOperand = before?.kind === "punctuation" && !["}", ")", "]", ">", ">>"].includes(before.text);
  return STATEMENT_WORDS.has(text) && !(isOperand && ["function", "class", "import"].includes(text));
}

/** Punctuation that starts a statement, or an operand, on a new line; any other goes on with the line before it. */
const STARTS_OPERAND = new Set(["!", "~", "{", "@"]);
/** Words that go on with the expression of the line before them. */
const CONTINUES_EXPRESSION = new Set(["as", "satisfies", "in", "instanceof"]);

/** Whether the token at `index`, the first of its line, belongs to the expression that starts at `start`. */
function isExpressionContinued(tokens: Token[], start: number, index: number): boolean {
  if (isStatementStart(tokens, index)) return false;
  const { kind, text } = tokens[index] as Token;
  if (
    kind === "punctuation"
      ? !STARTS_OPERAND.has(text)
      : kind === "identifier" && CONTINUES_EXPRESSION.has(text)
  )
    return true;
  const before = tokens[index - 1];
  // `form.name!` and `x as Promise<Pet[]>` end a value like a bracket does; `a >` waits for its right side.
  if (before?.kind !== "punctuation" || ["}", ")", "]", "!"].includes(before.text)) return false;
  return countClosedAngles(before) === 0 || skipGenericBackwards(tokens, index - 1) <= start;
}

/**
 * Index after an expression starting at `start`: a `,` or `;` at its depth, an unmatched closer, or a line that does
 * not go on with it, as in code without semicolons.
 */
export function findExpressionEnd(s: Scan, start: number): number {
  for (let index = start; index < s.tokens.length; index++) {
    const token = s.tokens[index] as Token;
    const isNewLine = index > start && token.line > (s.tokens[index - 1] as Token).line;
    if (isNewLine && !isExpressionContinued(s.tokens, start, index)) return index;
    if (token.kind !== "punctuation") continue;
    if (OPENERS[token.text] !== undefined) {
      const close = s.match[index] ?? -1;
      if (close < 0) return index;
      index = close;
      continue;
    }
    if (token.text === "<") index = Math.max(index, findTypeArgumentsEnd(s, index));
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
