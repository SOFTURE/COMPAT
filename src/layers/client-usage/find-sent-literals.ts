import { err, ok, type Result } from "../../result.js";
import type { Token } from "../persisted-enums/tokenize.js";
import { findInitializer } from "./declarations.js";
import { type ClientPackages, createNameResolver, type NameResolver } from "./module-names.js";
import { findPossibleChange, isWritten } from "./name-uses.js";
import { findOwnMutateCalls, MUTATE } from "./own-mutations.js";
import {
  findNamedMembers,
  readDeclaredNames,
  readDeclaredTypeNames,
  readHiddenWords,
  readLiteralTypes,
  readTemplateCode,
  readTypeParameters,
  readTypes,
  readUnreadWords,
  scanSource,
  type TypeMember,
} from "./read-typescript-client.js";
import { readZodTypes } from "./read-zod-types.js";
import { isReadByKey, readTextNames } from "./text-names.js";
import { isPunctuation, readTypeShape, type Scan, UNREAD_TYPE } from "./type-shape.js";
import { NON_NULLISH_TYPES } from "./type-values.js";

/** One file of a client's own sources. */
export type SourceFile = { path: string; text: string };

/** Where a client builds the request body it sends. */
export type SentSite = { path: string; line: number };

/** Why the call sites could not be proven to always send the property, and where the reader stopped. */
export type SentStop = { reason: string; site?: SentSite };

type SentQuery = {
  sources: readonly SourceFile[];
  /** The generated client function that sends the body. */
  functionName: string;
  /** Position of the body among the function's arguments. */
  bodyIndex: number;
  /** Property names from the body down to the property. */
  memberPath: string[];
  /** Types of the generated client, by name; the sources' own types are added. */
  clientTypes: Map<string, Map<string, TypeMember>>;
  /** Enums and unions of literals of the generated client; the sources' own are added. */
  clientLiteralTypes: ReadonlySet<string>;
  /** Path of the generated client, where an import of its types leads. */
  clientPath: string;
  /** Packages of the manifests; without them an import of a bare name leads nowhere. */
  packages?: ClientPackages | undefined;
};

export type File = {
  path: string;
  s: Scan;
  /** Words that also occur where the scan read no code, so a use of them may be missing from it. */
  hidden: Set<string>;
  /** Words the scan holds in no form: of a regular expression, or of a string that may be JSX text. */
  unread: Set<string>;
  /** The scans of the holes of its template literals and of the code in the attributes of its templates. */
  holes: Scan[];
  /** Of these, the attributes: `@submit="save"` hands the function on. */
  attributes: Scan[];
  /** Strings that may name a called member (`api["createPet"]`), with their token index. */
  named: Map<string, number>;
  /** The first line where the scan may have lost code; nothing in such a file is proven. */
  doubtLine: number | undefined;
  /** By variable name, whether any use in the file may give it another value; filled on demand. */
  changed: Map<string, boolean>;
};
/** Tokens `[start, end)` of one file. */
type Range = { file: File; start: number; end: number };
type Types = Map<string, Map<string, TypeMember>>;
type Context = {
  files: File[];
  /** Object types by name; a name declared more than once is left out. */
  types: Types;
  /** Enums and unions of literals: named types that never hold `null` or `undefined`; as `types`, without doubles. */
  literalTypes: Set<string>;
  /** Tells which file a name of another file comes from. */
  names: NameResolver;
  /** Names whose declarations are being read, as `<path>\0<name>`: two that lead to each other prove nothing. */
  visiting: Set<string>;
};
type FunctionNode = { open: number; close: number; bodyEnd: number; name?: string };
type Binding = { position: number; index: number; key?: string };

/** How many times a body may be passed on through a parameter before the resolver gives up. */
const MAX_FORWARDING = 1;
const CONTROL = new Set(["if", "for", "while", "switch", "catch", "with", "return"]);
const CHAIN_LINKS = new Set([".", "?."]);
const DECLARE = new Set(["const", "let", "var"]);
const VALUE_KEYWORDS = new Set(["function", "class", "enum", "namespace", "module"]);
const CONVERSIONS = new Set(["as", "satisfies"]);
/** Tokens after which `{` opens a type, not a function body: `(): { a: string } {`. */
const TYPE_CONTINUES = new Set([":", "|", "&", "<", ",", "=>"]);
/** Tokens before `name(...): T {` that make it a declaration, not a call followed by a `:`. */
const DECLARATION_PREFIX = new Set([
  "{",
  "}",
  ";",
  "async",
  "function",
  "public",
  "private",
  "protected",
  "static",
  "override",
]);

const scans = new WeakMap<readonly SourceFile[], File[]>();

export function scanSources(sources: readonly SourceFile[]): File[] {
  let files = scans.get(sources);
  if (files === undefined) {
    files = sources.map((source) => {
      const { s, doubtLine } = scanSource(source.text);
      const hidden = readHiddenWords(source.text);
      const { words: unread, holes } = readUnreadWords(source.text);
      const attributes = readTemplateCode(source.text, source.path).map((code) => scanSource(code).s);
      return {
        path: source.path,
        s,
        hidden,
        unread,
        holes: [...holes, ...attributes],
        attributes,
        named: findNamedMembers(s),
        doubtLine,
        changed: new Map(),
      };
    });
    scans.set(sources, files);
  }
  return files;
}

type CachedContext = Pick<SentQuery, "clientTypes" | "clientLiteralTypes" | "clientPath" | "packages"> & {
  context: Context;
};

/** The last context per sources: one client ref asks for many properties of the same generated client. */
const contexts = new WeakMap<readonly SourceFile[], CachedContext>();

function getContext(query: SentQuery): Context {
  const { sources, clientTypes, clientLiteralTypes, clientPath, packages } = query;
  const cached = contexts.get(sources);
  if (
    cached?.clientTypes === clientTypes &&
    cached.clientLiteralTypes === clientLiteralTypes &&
    cached.clientPath === clientPath &&
    cached.packages === packages
  ) {
    return cached.context;
  }
  const context = readContext(query);
  contexts.set(sources, { clientTypes, clientLiteralTypes, clientPath, packages, context });
  return context;
}

const isWhollyRead = (file: File) => file.doubtLine === undefined;

/** The types of the generated client and of the sources, without the names declared more than once. */
function readContext(query: SentQuery): Context {
  const files = scanSources(query.sources);
  const read = files.filter(isWhollyRead);
  const clientNames = new Set([...query.clientTypes.keys(), ...query.clientLiteralTypes]);
  const names = createNameResolver({
    files: read.map(({ path, s }) => ({
      path,
      s,
      declared: readDeclaredNames(s),
      typeParameters: readTypeParameters(s),
    })),
    client: { path: query.clientPath, declared: clientNames },
    packages: query.packages,
  });
  const types: Types = new Map();
  for (const [name, members] of query.clientTypes) {
    // What the generated client imports is declared where the reader does not look.
    types.set(
      name,
      hideUnknownTypes(members, (type) => clientNames.has(type) || NON_NULLISH_TYPES.has(type)),
    );
  }
  for (const { path, s } of read) {
    for (const [name, members] of readTypes(s)) {
      if (!types.has(name))
        types.set(
          name,
          hideUnknownTypes(members, (type) => isKnownName(names, path, type)),
        );
    }
  }
  for (const [name, members] of readZodTypes(read, names.findDeclaringFile)) {
    if (!types.has(name)) types.set(name, members);
  }
  const literalTypes = new Set(query.clientLiteralTypes);
  for (const { s } of read) for (const name of readLiteralTypes(s)) literalTypes.add(name);
  for (const name of findAmbiguousTypeNames(files, query)) {
    types.delete(name);
    literalTypes.delete(name);
  }
  return { files, types, literalTypes, names, visiting: new Set() };
}

/**
 * Whether a type name of the file at `path` is built in, or leads to a declaration that was read. Another type of the
 * same name (an unread file of the app, an installed package) must never stand in for it.
 */
function isKnownName(names: NameResolver, path: string, name: string): boolean {
  return names.isBound(path, name)
    ? names.findDeclaringFile(path, name) !== undefined
    : NON_NULLISH_TYPES.has(name);
}

/** The members, with every type whose declaration was not read as one nobody knows. */
function hideUnknownTypes(
  members: Map<string, TypeMember>,
  isKnown: (type: string) => boolean,
): Map<string, TypeMember> {
  return new Map(
    [...members].map(([name, { typeName, ...member }]) => [
      name,
      {
        ...member,
        ...(typeName !== undefined && isKnown(typeName) ? { typeName } : {}),
        valueTypes: member.valueTypes.every(isKnown) ? member.valueTypes : [UNREAD_TYPE],
      },
    ]),
  );
}

/**
 * The object literals a client's own code passes as the request body, when every one of them sets
 * the property to a value that cannot be `undefined` or `null`. A literal is the argument itself, a
 * `const` initialised with one, or one passed through a parameter of the enclosing function: a call of
 * that function, or `mutate`/`mutateAsync` of the hook that holds it as `mutationFn`. When any call,
 * argument or value cannot be followed, the first place the reader stopped, so a resolver miss never
 * proves "always sent".
 */
export function findSentLiterals(query: SentQuery): Result<SentSite[], SentStop> {
  const context = getContext(query);
  const calls = findCalls(context, query.functionName);
  if (!calls.ok) return calls;
  if (calls.value.length === 0) return err({ reason: `no call of ${query.functionName} in sources` });
  const sites = new Map<string, SentSite>();
  for (const call of calls.value) {
    const argument = readArgumentAt(call, query.bodyIndex);
    if (argument === undefined) return stopAt(call, call.start, "cannot follow the body argument");
    const literals = resolveLiterals(context, argument, {
      depth: 0,
      what: "the body argument",
      path: query.memberPath,
    });
    if (!literals.ok) return literals;
    for (const literal of literals.value) {
      const values = readPath(context, literal, query.memberPath);
      if (!values.ok) return values;
      const nullable = values.value.find((value) => !isNonNullish(context, value));
      if (nullable !== undefined) {
        return stopAt(nullable, nullable.start, `cannot prove ${formatExpression(nullable)} non-null`);
      }
      const site = toSite(literal, literal.start);
      sites.set(`${site.path}:${site.line}`, site);
    }
  }
  return ok([...sites.values()]);
}

/**
 * Type names declared more than once: in two source files (each form with its own `FormValues`), twice in one,
 * or in the sources and in the generated client. Such a name is no single type, so it proves nothing.
 */
function findAmbiguousTypeNames(files: File[], query: SentQuery): Set<string> {
  const seen = new Set([...query.clientTypes.keys(), ...query.clientLiteralTypes]);
  const ambiguous = new Set<string>();
  for (const file of files) {
    for (const name of readDeclaredTypeNames(file.s)) {
      if (seen.has(name)) ambiguous.add(name);
      seen.add(name);
    }
  }
  return ambiguous;
}

/**
 * Whether every name a value may come from is a type the reader knows to hold neither `null` nor `undefined`: a
 * primitive, an object type or a literal type of the sources. `any`, `unknown`, a type parameter and an alias
 * (`Maybe<T>`, `type Name = string | undefined`) are not, so they prove nothing.
 */
function isNonNullishType(context: Context, valueTypes: readonly string[]): boolean {
  return valueTypes.every(
    (name) => NON_NULLISH_TYPES.has(name) || context.types.has(name) || context.literalTypes.has(name),
  );
}

function toSite(range: { file: File }, index: number): SentSite {
  return { path: range.file.path, line: tokenAt(range, index).line };
}

/** A stop at token `index`: `<reason> at <path>:<line>`. */
function stopAt(range: { file: File }, index: number, reason: string): { ok: false; error: SentStop } {
  const site = toSite(range, index);
  return err({ reason: `${reason} at ${site.path}:${site.line}`, site });
}

function stopInDoubt(path: string, line: number): { ok: false; error: SentStop } {
  return err({ reason: `cannot read all of the code at ${path}:${line}`, site: { path, line } });
}

/** The expression as source-like text: `data.daysOfWeek`, `a ?? undefined`. */
function formatExpression(expression: Range): string {
  const range = trim(expression);
  let text = "";
  for (let index = range.start; index < range.end; index++) {
    const token = tokenAt(range, index);
    const piece = token.kind === "string" ? JSON.stringify(token.text) : token.text;
    if (text === "") {
      text = piece;
      continue;
    }
    const previous = tokenAt(range, index - 1);
    // The tokenizer splits `??`, `||` and `===` into single characters.
    const isOperatorPart =
      token.kind === "punctuation" &&
      previous.kind === "punctuation" &&
      /^[?|&=]{2}$/.test(previous.text + piece);
    const isTight =
      isOperatorPart ||
      [".", "?.", "!", ")", "]"].includes(piece) ||
      [".", "?.", "(", "["].includes(previous.text);
    text += isTight ? piece : ` ${piece}`;
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function tokenAt(range: { file: File }, index: number): Token {
  return range.file.s.tokens[index] as Token;
}

function isIdentifier(token: Token | undefined, text?: string): boolean {
  return token?.kind === "identifier" && (text === undefined || token.text === text);
}

/**
 * The `(` of every call of `name` in the sources; a stop where `name` is also used other than called, and where the
 * file that calls it is not read as a whole.
 */
function findCalls(context: Context, name: string, declared?: Range): Result<Range[], SentStop> {
  const calls: Range[] = [];
  for (const file of context.files) {
    const { tokens, match } = file.s;
    for (let index = 0; index < tokens.length; index++) {
      if (!isIdentifier(tokens[index], name)) continue;
      if (declared?.file === file && declared.start === index) continue;
      if (isPunctuation(tokens[index + 1], "(")) {
        const close = match[index + 1] ?? -1;
        if (close >= 0 && !isDeclaration(file, index, close)) {
          if (file.doubtLine !== undefined) return stopInDoubt(file.path, file.doubtLine);
          calls.push({ file, start: index + 1, end: close + 1 });
          continue;
        }
        // A declaration of `name` neither calls it nor passes it around.
        if (close >= 0) continue;
      }
      // `import { name as other }` lets the file call it as `other`, which is never looked for.
      if (isImported(file, index) && !isIdentifier(tokens[index + 1], "as")) continue;
      return stopAt({ file }, index, `${name} is used without a call`);
    }
    const named = file.named.get(name);
    if (named !== undefined) return stopAt({ file }, named, `${name} is used without a call`);
    if (file.hidden.has(name) || isInAttribute(file, name)) {
      return err({ reason: `${name} also occurs in ${file.path} where the reader reads no code` });
    }
  }
  return ok(calls);
}

/** Whether the code in an attribute of a template names a variable or a function: `@submit="save"`. */
const isInAttribute = (file: File, name: string) =>
  file.attributes.some(({ tokens }) => tokens.some((token) => isIdentifier(token, name)));

/**
 * `name(...) {`, `name(...) =>` and `name(...): T {` declare a function or method, they do not call
 * one. The return type form counts only where a declaration can start, so `c ? f(x) : y` stays a call.
 */
function isDeclaration(file: File, nameIndex: number, close: number): boolean {
  const { tokens } = file.s;
  const after = tokens[close + 1];
  if (isPunctuation(after, "{") || isPunctuation(after, "=>")) return true;
  if (!isPunctuation(after, ":")) return false;
  const before = tokens[nameIndex - 1];
  const isMemberStart =
    before === undefined || (before.kind !== "string" && DECLARATION_PREFIX.has(before.text));
  return isMemberStart && readFunction(file, nameIndex + 1, close) !== undefined;
}

/** The identifier at `index` is a name in an `import { ... }` clause. */
function isImported(file: File, index: number): boolean {
  const { tokens } = file.s;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const token = tokens[cursor] as Token;
    if (isIdentifier(token, "import")) return true;
    const isClause =
      isIdentifier(token) ||
      isPunctuation(token, ",") ||
      isPunctuation(token, "{") ||
      isPunctuation(token, "*");
    if (!isClause) return false;
  }
  return false;
}

/** The argument at `position`; `undefined` when it is missing or a spread before it may shift it (`save(...ids, body)`). */
function readArgumentAt(call: Range, position: number): Range | undefined {
  const items = readArguments(call).slice(0, position + 1);
  const { tokens } = call.file.s;
  return items.some((item) => isPunctuation(tokens[item.start], ".")) ? undefined : items[position];
}

/** The top-level items of the bracket opened at `range.start`, split at commas. */
function readArguments(range: Range): Range[] {
  const { match, tokens } = range.file.s;
  const close = match[range.start] ?? -1;
  const items: Range[] = [];
  if (close < 0) return items;
  let start = range.start + 1;
  for (let index = start; index <= close; index++) {
    const token = tokens[index] as Token;
    if (index < close && token.kind === "punctuation" && "([{".includes(token.text)) {
      index = Math.max(index, match[index] ?? index);
      continue;
    }
    if (index === close || isPunctuation(token, ",")) {
      if (index > start) items.push({ file: range.file, start, end: index });
      start = index + 1;
    }
  }
  return items;
}

/**
 * The range without wrapping parentheses and trailing `as T` / `satisfies T`. In `a as T || b` the conversion belongs
 * to the left operand only, so the expression stays whole.
 */
function trim(range: Range): Range {
  let { start, end } = range;
  const { match, tokens } = range.file.s;
  for (;;) {
    for (let index = start; index < end; index++) {
      const token = tokens[index] as Token;
      if (token.kind === "punctuation" && "([{".includes(token.text)) {
        index = Math.max(index, match[index] ?? index);
        continue;
      }
      if (index > start && token.kind === "identifier" && CONVERSIONS.has(token.text)) {
        const type = { file: range.file, start: index, end };
        if (findTopLevel(type, (at) => isOperator(tokens, at)) < 0) end = index;
        break;
      }
    }
    if (end - start >= 2 && isPunctuation(tokens[start], "(") && match[start] === end - 1) {
      start++;
      end--;
      continue;
    }
    return { file: range.file, start, end };
  }
}

type Followed = {
  /** How often the object was passed on through a parameter so far. */
  depth: number;
  /** Names the expression in the stop when it cannot be followed. */
  what: string;
  /** The members from the object down to the property. */
  path: readonly string[];
};

/** The object literals an expression evaluates to, when nothing may change what they set at `path`. */
function resolveLiterals(context: Context, expression: Range, followed: Followed): Result<Range[], SentStop> {
  const range = trim(expression);
  const { tokens, match } = range.file.s;
  if (isPunctuation(tokens[range.start], "{") && match[range.start] === range.end - 1) return ok([range]);
  if (range.end - range.start !== 1 || !isIdentifier(tokens[range.start])) {
    return stopAt(range, range.start, `cannot follow ${followed.what}`);
  }
  return resolveIdentifier(context, range, followed);
}

function resolveIdentifier(
  context: Context,
  at: Range,
  { depth, what, path }: Followed,
): Result<Range[], SentStop> {
  const name = tokenAt(at, at.start).text;
  for (const node of findEnclosingFunctions(at.file, at.start)) {
    const binding = findBinding(at.file, node, name);
    if (binding === undefined) continue;
    const site = toSite(at, node.open);
    const reason = `cannot follow ${name} past ${node.name ?? "an anonymous function"} (${site.path}:${site.line})`;
    const stop = err({ reason, site });
    if (depth >= MAX_FORWARDING) return stop;
    const scope = { start: node.open, end: node.bodyEnd };
    const change = findChange(at, { ...scope, declared: binding.index, path });
    if (change !== undefined) return change;
    const callers = findCallers(context, at.file, node, binding.position);
    if (callers === undefined || (callers.ok && callers.value.length === 0)) return stop;
    if (!callers.ok) return callers;
    const literals: Range[] = [];
    const passed = binding.key === undefined ? path : [binding.key, ...path];
    for (const caller of callers.value) {
      const resolved = resolveLiterals(context, caller, { depth: depth + 1, what, path: passed });
      if (!resolved.ok) return resolved;
      for (const literal of resolved.value) {
        if (binding.key === undefined) {
          literals.push(literal);
          continue;
        }
        const value = findProperty(literal, binding.key);
        if (value === undefined) return stopAt(literal, literal.start, `cannot follow ${binding.key}`);
        const inner = resolveLiterals(context, value, { depth: depth + 1, what: binding.key, path });
        if (!inner.ok) return inner;
        literals.push(...inner.value);
      }
    }
    return ok(literals);
  }
  return resolveConst(at, path) ?? stopAt(at, at.start, `cannot follow ${what}`);
}

/** A stop where the object named at `at` may be changed between its literal and the call; `undefined` when nowhere. */
function findChange(
  at: Range,
  scope: { start: number; end: number; declared: number; path: readonly string[] },
): { ok: false; error: SentStop } | undefined {
  const name = tokenAt(at, at.start).text;
  const { s, holes, unread, path } = at.file;
  const index = findPossibleChange(s, { ...scope, name, use: at.start });
  if (index !== undefined) return stopAt(at, index, `${name} may be changed`);
  const isHidden = unread.has(name) || holes.some((hole) => isWritten(hole, name));
  return isHidden
    ? err({ reason: `${name} also occurs in ${path} where the reader reads no code` })
    : undefined;
}

/**
 * The literal of the one `const name = { ... }` whose block holds the use at `at`; `undefined` when there is no such
 * declaration or several, a stop when the object may be changed in that block.
 */
function resolveConst(at: Range, path: readonly string[]): Result<Range[], SentStop> | undefined {
  const { file, start: use } = at;
  const { tokens, match, block } = file.s;
  const name = tokenAt(at, use).text;
  const declared = tokens.flatMap((token, index) => {
    const open = block[index] ?? -1;
    const isAround = open < 0 || (open < use && (match[open] ?? -1) > use);
    return isIdentifier(token, name) && DECLARE.has(tokens[index - 1]?.text ?? "") && isAround ? [index] : [];
  });
  const [index, second] = declared;
  if (index === undefined || second !== undefined || tokens[index - 1]?.text !== "const") return undefined;
  const open = findInitializer(file.s, index + 1) + 1;
  const close = match[open] ?? -1;
  if (open === 0 || !isPunctuation(tokens[open], "{") || close < 0) return undefined;
  // `{ ... }.body` or `{ ... } + x` is not the literal it starts with.
  const after = tokens[close + 1];
  if (after?.kind === "punctuation" && ![";", ",", "}"].includes(after.text)) return undefined;
  const scope = block[index] ?? -1;
  const change = findChange(at, {
    start: Math.max(scope, 0),
    end: scope < 0 ? tokens.length : (match[scope] as number),
    declared: index,
    path,
  });
  return change ?? ok([{ file, start: open, end: close + 1 }]);
}

/** Functions whose body holds `index`, innermost first. */
function findEnclosingFunctions(file: File, index: number): FunctionNode[] {
  const nodes: FunctionNode[] = [];
  const { tokens, match } = file.s;
  for (let open = index - 1; open >= 0; open--) {
    if (!isPunctuation(tokens[open], "(")) continue;
    const close = match[open] ?? -1;
    if (close < 0 || close >= index || CONTROL.has(tokens[open - 1]?.text ?? "")) continue;
    const node = readFunction(file, open, close);
    if (node !== undefined && node.bodyEnd > index) nodes.push(node);
  }
  return nodes;
}

/** The function whose parameter list is `(open, close)`, or `undefined` when the parentheses are not one. */
function readFunction(file: File, open: number, close: number): FunctionNode | undefined {
  const { tokens, match } = file.s;
  let cursor = close + 1;
  if (isPunctuation(tokens[cursor], ":")) {
    // A return type annotation runs until the `=>` or the `{` of the body.
    for (cursor++; cursor < tokens.length; cursor++) {
      const token = tokens[cursor] as Token;
      if (isPunctuation(token, "=>")) break;
      if (isPunctuation(token, "{") && !TYPE_CONTINUES.has(tokens[cursor - 1]?.text ?? "")) break;
      if (isPunctuation(token, ";")) return undefined;
      if (token.kind === "punctuation" && "([{".includes(token.text))
        cursor = Math.max(cursor, match[cursor] ?? cursor);
    }
  }
  let bodyEnd: number;
  if (isPunctuation(tokens[cursor], "{")) bodyEnd = match[cursor] ?? -1;
  else if (isPunctuation(tokens[cursor], "=>")) {
    bodyEnd = isPunctuation(tokens[cursor + 1], "{")
      ? (match[cursor + 1] ?? -1)
      : findExpressionEnd(file, cursor + 1);
  } else return undefined;
  if (bodyEnd < 0) return undefined;
  const node: FunctionNode = { open, close, bodyEnd };
  const name = readFunctionName(file, open);
  if (name !== undefined) node.name = name;
  return node;
}

/** `name(`, `function name(`, `name = (`, `name: async (`; anything else is anonymous. */
function readFunctionName(file: File, open: number): string | undefined {
  const { tokens } = file.s;
  let cursor = open - 1;
  if (isIdentifier(tokens[cursor], "async")) cursor--;
  if (isIdentifier(tokens[cursor], "function")) cursor--;
  const token = tokens[cursor];
  if (isPunctuation(token, "=") || isPunctuation(token, ":")) {
    const name = tokens[cursor - 1];
    return isIdentifier(name) ? (name as Token).text : undefined;
  }
  if (isIdentifier(token) && !CONTROL.has((token as Token).text)) return (token as Token).text;
  return undefined;
}

/** The end of an expression starting at `start`: the first top-level `,` or `;`, or the enclosing closer. */
function findExpressionEnd(file: File, start: number): number {
  const { tokens, match } = file.s;
  for (let index = start; index < tokens.length; index++) {
    const token = tokens[index] as Token;
    if (token.kind !== "punctuation") continue;
    if ("([{".includes(token.text)) {
      index = Math.max(index, match[index] ?? index);
      continue;
    }
    if (",;)]}".includes(token.text)) return index;
  }
  return tokens.length;
}

/** The parameter of the function that binds `name`: directly, or as a key of a destructured object. */
function findBinding(file: File, node: FunctionNode, name: string): Binding | undefined {
  const { tokens, match } = file.s;
  const parameters = readArguments({ file, start: node.open, end: node.close + 1 });
  for (const [position, parameter] of parameters.entries()) {
    const first = tokens[parameter.start];
    if (isIdentifier(first, name)) return { position, index: parameter.start };
    if (!isPunctuation(first, "{")) continue;
    const pattern = { file, start: parameter.start, end: (match[parameter.start] ?? parameter.start) + 1 };
    for (const item of readArguments(pattern)) {
      const key = tokens[item.start];
      const isShorthand = item.end - item.start === 1 && isIdentifier(key, name);
      const isRenamed =
        item.end - item.start === 3 &&
        isPunctuation(tokens[item.start + 1], ":") &&
        isIdentifier(tokens[item.start + 2], name);
      if (isShorthand || isRenamed) return { position, index: item.end - 1, key: (key as Token).text };
    }
  }
  return undefined;
}

/**
 * The arguments passed at `position` to the function: by its callers, or by `mutate` of the hook holding
 * it. `undefined` when the function or hook cannot be followed; a stop where its name is used uncalled.
 */
function findCallers(
  context: Context,
  file: File,
  node: FunctionNode,
  position: number,
): Result<Range[], SentStop> | undefined {
  if (node.name === undefined) return undefined;
  let calls: Result<Range[], SentStop> | undefined;
  if (node.name === "mutationFn") {
    const hook = findEnclosingFunctions(file, node.open).find((outer) => outer.name !== undefined);
    if (hook?.name === undefined || isImportedOtherwise(context, file, hook)) return undefined;
    const mutations = findMutateCalls(context, hook.name);
    const own = mutations && findCallsInHook(file, hook, node);
    calls = own && ok([...own, ...mutations]);
  } else {
    if (isImportedOtherwise(context, file, node)) return undefined;
    // `services[name](body)` calls the function by its name in a string.
    const isReadByName =
      readTextNames(context.files).has(node.name) &&
      isReadByKey({ files: context.files, names: context.names, target: file.path });
    if (isReadByName) return undefined;
    const nameIndex = findNameIndex(file, node.open);
    calls = findCalls(
      context,
      node.name,
      nameIndex === undefined ? undefined : { file, start: nameIndex, end: nameIndex + 1 },
    );
  }
  if (calls === undefined || !calls.ok) return calls;
  const callers: Range[] = [];
  for (const call of calls.value) {
    const argument = readArgumentAt(call, position);
    if (argument === undefined) return undefined;
    callers.push(argument);
  }
  return ok(callers);
}

/** The calls of `mutate` in the hook that holds the mutation; `undefined` when the hook hands it on otherwise. */
function findCallsInHook(file: File, hook: FunctionNode, mutationFn: FunctionNode): Range[] | undefined {
  const { s } = file;
  const member = findNameIndex(file, mutationFn.open);
  // Code of the hook that the scan does not hold may call it too.
  const isLost = (name: string) => file.hidden.has(name) || isInAttribute(file, name);
  if (member === undefined || !isWhollyRead(file)) return undefined;
  const findFunctions = (index: number) => findEnclosingFunctions(file, index);
  const found = findOwnMutateCalls({ s, node: hook, findFunctions, isLost }, member);
  return found?.map((start) => ({ file, start, end: (s.match[start] ?? start) + 1 }));
}

/** The last part of a module path without its extension; the folder for an `index` file. */
function getModuleName(path: string): string {
  const segments = path.split("/").map((segment) => segment.replace(/\.(?:[cm]?[jt]sx?|vue|svelte)$/, ""));
  return (segments.at(-1) === "index" ? segments.at(-2) : segments.at(-1)) ?? "";
}

/** Whether the file exports the function whose name is at `nameIndex` as its default, in place or by its name. */
function isDefaultExport({ s: { tokens } }: File, nameIndex: number): boolean {
  if (isIdentifier(tokens[nameIndex - 1], "function")) {
    const isAsync = isIdentifier(tokens[nameIndex - 2], "async");
    if (isIdentifier(tokens[nameIndex - (isAsync ? 3 : 2)], "default")) return true;
  }
  const name = tokens[nameIndex]?.text;
  return tokens.some(
    (token, index) =>
      isIdentifier(token, name) &&
      isIdentifier(tokens[index - 1], "default") &&
      isIdentifier(tokens[index - 2], "export"),
  );
}

/**
 * Whether a function is the default export of its file (`export default function name(...)`) and another file may import it under a name of its own
 * (`import submit from "./save"`), whose calls are never looked for.
 */
function isImportedOtherwise(context: Context, file: File, node: FunctionNode): boolean {
  const nameIndex = findNameIndex(file, node.open);
  if (nameIndex === undefined || !isDefaultExport(file, nameIndex)) return false;
  const moduleName = getModuleName(file.path);
  return context.files.some(({ s: { tokens } }) =>
    tokens.some((token, index) => {
      if (token.kind !== "string" || getModuleName(token.text) !== moduleName) return false;
      if (!isIdentifier(tokens[index - 1], "from")) {
        return isPunctuation(tokens[index - 1], "(") && isIdentifier(tokens[index - 2], "import");
      }
      let start = index - 2;
      while (start >= 0 && !["import", "export"].includes(tokens[start]?.text ?? "")) start--;
      const first = tokens[start + 1];
      const isOwnName =
        isIdentifier(first, node.name) || isPunctuation(first, "{") || isIdentifier(first, "type");
      const hasDefault = tokens.slice(start + 1, index - 1).some((part) => isIdentifier(part, "default"));
      return !isOwnName || hasDefault;
    }),
  );
}

function findNameIndex(file: File, open: number): number | undefined {
  const { tokens } = file.s;
  for (let cursor = open - 1; cursor >= Math.max(0, open - 4); cursor--) {
    const token = tokens[cursor] as Token;
    if (isIdentifier(token) && !["async", "function"].includes(token.text)) return cursor;
  }
  return undefined;
}

/**
 * Whether the identifier at `index`, which is no call, only declares the function or passes it on under its own name:
 * `const useSave = ...`, an item of an `import` or `export` list, `export default useSave`, `typeof useSave`. Under
 * another name (`useSave as useStore`, `const run = useSave`) its calls are never looked for.
 */
function isNameOnly(file: File, index: number): boolean {
  const { tokens, block } = file.s;
  const before = tokens[index - 1];
  if (isIdentifier(tokens[index + 1], "as")) return false;
  const isDeclared = before?.kind === "identifier" && [...DECLARE, "typeof", "default"].includes(before.text);
  if (isDeclared || isImported(file, index)) return true;
  const list = tokens[(block[index] ?? -1) - 1];
  return isIdentifier(list, "export") && ["{", ","].includes(before?.text ?? "");
}

/**
 * The `(` of every `v.mutate(...)` / `v.mutateAsync(...)` where `const v = hook(...)`, and of every
 * `mutate(...)` destructured as `const { mutate } = hook(...)`. `undefined` when a mutate function is
 * used other than called, or the hook's result is used in a way the resolver does not read.
 */
function findMutateCalls(context: Context, hook: string): Range[] | undefined {
  const calls: Range[] = [];
  for (const file of context.files) {
    const { tokens, match } = file.s;
    if (file.hidden.has(hook) || file.named.has(hook) || isInAttribute(file, hook)) return undefined;
    for (let index = 0; index < tokens.length; index++) {
      if (!isIdentifier(tokens[index], hook)) continue;
      if (!isPunctuation(tokens[index + 1], "(")) {
        if (isNameOnly(file, index)) continue;
        return undefined;
      }
      if (!isPunctuation(tokens[index - 1], "=")) {
        if (isImported(file, index) || readFunctionName(file, index + 1) === hook) continue;
        return undefined;
      }
      if (!isWhollyRead(file)) return undefined;
      const target = tokens[index - 2];
      let names: number[];
      if (isIdentifier(target) && DECLARE.has(tokens[index - 3]?.text ?? "")) {
        names = [];
        const found = findMemberCalls(file, (target as Token).text, calls);
        if (!found) return undefined;
      } else if (isPunctuation(target, "}")) {
        const open = match[index - 2] ?? -1;
        if (open < 0 || !DECLARE.has(tokens[open - 1]?.text ?? "")) return undefined;
        const mutations = readMutateNames(file, open);
        if (mutations === undefined) return undefined;
        names = mutations;
      } else return undefined;
      for (const name of names) {
        // The destructuring itself names the function once without calling it.
        const declared = { file, start: name, end: name + 1 };
        const direct = findCalls({ ...context, files: [file] }, (tokens[name] as Token).text, declared);
        if (!direct.ok) return undefined;
        calls.push(...direct.value);
      }
    }
  }
  return calls.length > 0 ? calls : undefined;
}

/**
 * Token indexes of the local names of `mutate` / `mutateAsync` in `{ mutate, mutateAsync: save }`; `undefined`
 * when a rest element takes the members nobody named.
 */
function readMutateNames(file: File, open: number): number[] | undefined {
  const { tokens } = file.s;
  const names: number[] = [];
  for (const item of readArguments({ file, start: open, end: open + 1 })) {
    if (isPunctuation(tokens[item.start], ".")) return undefined;
    if (!MUTATE.has(tokens[item.start]?.text ?? "")) continue;
    const isRenamed = isPunctuation(tokens[item.start + 1], ":") && isIdentifier(tokens[item.start + 2]);
    names.push(isRenamed ? item.start + 2 : item.start);
  }
  return names;
}

/**
 * Adds the `(` of every `variable.mutate(` in the file; false when `variable.mutate` is used uncalled, or the
 * variable other than through a member (`const { mutate } = create`, `useSave(create)`).
 */
function findMemberCalls(file: File, variable: string, calls: Range[]): boolean {
  const { tokens, match } = file.s;
  if (file.hidden.has(variable) || isHandedOnInAttribute(file, variable)) return false;
  for (let index = 0; index < tokens.length; index++) {
    if (!isIdentifier(tokens[index], variable)) continue;
    const before = tokens[index - 1];
    const isOwnName =
      before?.kind === "punctuation"
        ? CHAIN_LINKS.has(before.text) ||
          ("{,".includes(before.text) && isPunctuation(tokens[index + 1], ":"))
        : DECLARE.has(before?.text ?? "");
    if (isOwnName) continue;
    if (!isPunctuation(tokens[index + 1], ".")) return false;
    if (!MUTATE.has(tokens[index + 2]?.text ?? "")) continue;
    if (!isPunctuation(tokens[index + 3], "(")) return false;
    const close = match[index + 3] ?? -1;
    if (close < 0) return false;
    calls.push({ file, start: index + 3, end: close + 1 });
  }
  return true;
}

/** Whether an attribute of a template uses the variable other than by a member that sends nothing (`save.isPending`). */
const isHandedOnInAttribute = (file: File, variable: string) =>
  file.attributes.some(({ tokens }) =>
    tokens.some((token, index) => {
      if (!isIdentifier(token, variable) || CHAIN_LINKS.has(tokens[index - 1]?.text ?? "")) return false;
      const member = CHAIN_LINKS.has(tokens[index + 1]?.text ?? "") ? tokens[index + 2] : undefined;
      return member?.kind !== "identifier" || MUTATE.has(member.text);
    }),
  );

/** The value of `key` set by an object literal; `undefined` when absent, spread over or computed. */
function findProperty(literal: Range, key: string): Range | undefined {
  const { tokens } = literal.file.s;
  let value: Range | undefined;
  for (const item of readArguments(literal)) {
    const first = tokens[item.start] as Token;
    // A spread or computed key may set the property to anything.
    if (isPunctuation(first, ".") || isPunctuation(first, "[")) return undefined;
    const isKey = (first.kind === "identifier" || first.kind === "string") && first.text === key;
    if (!isKey) continue;
    if (item.end - item.start === 1) value = item;
    else if (isPunctuation(tokens[item.start + 1], ":"))
      value = { file: item.file, start: item.start + 2, end: item.end };
    else return undefined;
  }
  return value;
}

/** The values the literal sets at the end of the path, walking nested literals; a stop when not readable. */
function readPath(context: Context, literal: Range, path: string[]): Result<Range[], SentStop> {
  const [key, ...rest] = path;
  if (key === undefined) return stopAt(literal, literal.start, "cannot follow the body argument");
  const value = findProperty(literal, key);
  if (value === undefined) return stopAt(literal, literal.start, `cannot prove ${key} is set`);
  if (rest.length === 0) return ok([value]);
  const inner = resolveLiterals(context, value, { depth: MAX_FORWARDING, what: key, path: rest });
  if (!inner.ok) return inner;
  const values: Range[] = [];
  for (const nested of inner.value) {
    const found = readPath(context, nested, rest);
    if (!found.ok) return found;
    values.push(...found.value);
  }
  return ok(values);
}

/** Whether `?`, `||` or `&&` starts at `index`: an operator that no type after `as` holds at its top level. */
function isOperator(tokens: Token[], index: number): boolean {
  const isDouble = ["|", "&"].some(
    (sign) => isPunctuation(tokens[index], sign) && isPunctuation(tokens[index + 1], sign),
  );
  return isDouble || isPunctuation(tokens[index], "?");
}

/** The first index outside brackets in the range that passes `test`; -1 when none. */
function findTopLevel(range: Range, test: (index: number) => boolean): number {
  const { tokens, match } = range.file.s;
  for (let index = range.start; index < range.end; index++) {
    const token = tokens[index] as Token;
    if (token.kind === "punctuation" && "([{".includes(token.text)) {
      index = Math.max(index, match[index] ?? index);
      continue;
    }
    if (test(index)) return index;
  }
  return -1;
}

/** Whether an expression can never evaluate to `undefined` or `null`. */
function isNonNullish(context: Context, expression: Range): boolean {
  const range = trim(expression);
  const { tokens, match } = range.file.s;
  const isQuestion = (index: number) =>
    isPunctuation(tokens[index], "?") &&
    !isPunctuation(tokens[index + 1], "?") &&
    !isPunctuation(tokens[index - 1], "?");
  const question = findTopLevel(range, isQuestion);
  if (question >= 0) {
    let depth = 0;
    const colon = findTopLevel({ ...range, start: question + 1 }, (index) => {
      if (isQuestion(index)) depth++;
      else if (isPunctuation(tokens[index], ":") && depth-- === 0) return true;
      return false;
    });
    if (colon < 0) return false;
    return (
      isNonNullish(context, { ...range, start: question + 1, end: colon }) &&
      isNonNullish(context, { ...range, start: colon + 1 })
    );
  }
  // `a ?? b` and `a || b` are never nullish when `b` is not.
  const fallback = findTopLevel(
    range,
    (index) =>
      (isPunctuation(tokens[index], "?") && isPunctuation(tokens[index + 1], "?")) ||
      (isPunctuation(tokens[index], "|") && isPunctuation(tokens[index + 1], "|")),
  );
  if (fallback >= 0) return isNonNullish(context, { ...range, start: fallback + 2 });
  const first = tokens[range.start];
  if (first === undefined || range.end <= range.start) return false;
  const length = range.end - range.start;
  if ((isPunctuation(first, "[") || isPunctuation(first, "{")) && match[range.start] === range.end - 1)
    return true;
  if (length === 1) {
    if (first.kind === "string" || first.kind === "number") return true;
    if (first.kind !== "identifier") return false;
    if (first.text === "true" || first.text === "false") return true;
    if (first.text === "null" || first.text === "undefined") return false;
  }
  // `!a && b` and `typeof a === "string" && a` evaluate to their right operand.
  const isAnd = (index: number) => isPunctuation(tokens[index], "&") && isPunctuation(tokens[index + 1], "&");
  if (findTopLevel(range, isAnd) >= 0) return false;
  if (isPunctuation(first, "!") || isIdentifier(first, "typeof")) return true;
  if (isIdentifier(first, "new")) return isConstruction(range);
  return isDeclaredNonNullish(context, range);
}

/** `new Name(...)` and nothing after it: `new URLSearchParams(q).get("a")` is whatever the member gives. */
function isConstruction(range: Range): boolean {
  const { tokens, match } = range.file.s;
  let cursor = range.start + 1;
  while (isIdentifier(tokens[cursor]) && isPunctuation(tokens[cursor + 1], ".")) cursor += 2;
  if (!isIdentifier(tokens[cursor])) return false;
  cursor++;
  if (isPunctuation(tokens[cursor], "(")) cursor = (match[cursor] ?? range.end) + 1;
  return cursor === range.end;
}

/** `a` or `a.b.c` whose declared types have neither `undefined` nor `null` on the way. */
function isDeclaredNonNullish(context: Context, range: Range): boolean {
  const { tokens } = range.file.s;
  const chain: string[] = [];
  for (let index = range.start; index < range.end; index += 2) {
    if (!isIdentifier(tokens[index])) return false;
    chain.push((tokens[index] as Token).text);
    if (index + 1 < range.end && !isPunctuation(tokens[index + 1], ".")) return false;
  }
  const [root, ...members] = chain;
  if (root === undefined) return false;
  const visited = `${range.file.path}\0${root}`;
  if (context.visiting.has(visited)) return false;
  context.visiting.add(visited);
  const declarations = readDeclarations(context, range.file, root);
  context.visiting.delete(visited);
  if (declarations.length === 0 || declarations.some((declaration) => !declaration.isNonNullish))
    return false;
  if (members.length === 0) return true;
  let typeName = declarations[0]?.typeName;
  if (typeName === undefined || declarations.some((declaration) => declaration.typeName !== typeName))
    return false;
  for (const member of members) {
    const declared: TypeMember | undefined = context.types.get(typeName ?? "")?.get(member);
    if (declared === undefined || declared.isOptional || declared.isNullable) return false;
    if (!isNonNullishType(context, declared.valueTypes)) return false;
    typeName = declared.containers === undefined ? declared.typeName : undefined;
  }
  return true;
}

type Declaration = { isNonNullish: boolean; typeName?: string };

/**
 * Whether the identifier at `index` is bound where the reader reads no type: in a destructuring pattern of a
 * declaration or of a function's parameters (`const { name } = values`, `({ name }: Props) =>`), as the parameter
 * of an arrow without parentheses (`name => ...`), as a `catch` parameter or by an import. A group in a parameter list counts whatever it is, so a doubt reads as a binding.
 */
function isUntypedBinding(file: File, index: number): boolean {
  const { tokens, match } = file.s;
  if (isImported(file, index)) return true;
  // `body => ...`: a parameter without parentheses.
  if (isPunctuation(tokens[index + 1], "=>")) return true;
  if (isIdentifier(tokens[index - 2], "catch") && isPunctuation(tokens[index - 1], "(")) return true;
  let inner = index;
  for (let open = index - 1; open >= 0; open--) {
    const token = tokens[open] as Token;
    if (token.kind !== "punctuation" || !"([{".includes(token.text)) continue;
    if ((match[open] ?? -1) < inner) continue;
    if (token.text === "(") {
      // A group right inside the parentheses of a function: a parameter pattern, or the type of one.
      const isControl = CONTROL.has(tokens[open - 1]?.text ?? "");
      return inner !== index && !isControl && readFunction(file, open, match[open] as number) !== undefined;
    }
    if (DECLARE.has(tokens[open - 1]?.text ?? "")) return true;
    inner = open;
  }
  return false;
}

/** Whether a write, or a use where the reader reads no code, may leave the variable with any value. */
function mayBeChanged(file: File, name: string): boolean {
  const known = file.changed.get(name);
  if (known !== undefined) return known;
  const isChanged = file.unread.has(name) || [file.s, ...file.holes].some((s) => isWritten(s, name));
  file.changed.set(name, isChanged);
  return isChanged;
}

/** Whether the identifier at `index` names a function, a class, an enum or a namespace, which is no typed value. */
function isDeclaredValue(file: File, index: number): boolean {
  const before = file.s.tokens[index - 1];
  const keyword = isPunctuation(before, "*") ? file.s.tokens[index - 2] : before;
  return keyword?.kind === "identifier" && VALUE_KEYWORDS.has(keyword.text);
}

/**
 * The token that names a parameter: the last one before its type, its default or its end, so a modifier
 * (`private readonly days?: string`), a decorator or the dots of a rest parameter stand in front of it.
 */
function findParameterName(parameter: Range): number {
  const { tokens } = parameter.file.s;
  const end = findTopLevel(parameter, (at) =>
    ["?", ":", "="].some((text) => isPunctuation(tokens[at], text)),
  );
  return (end < 0 ? parameter.end : end) - 1;
}

/**
 * Every declaration of `name` in the file: typed parameters and `const` / `let` / `var`. A binding the reader
 * reads no type from counts as one that may be `undefined`, so another declaration of the same name elsewhere
 * in the file never stands in for it.
 */
function readDeclarations(context: Context, file: File, name: string): Declaration[] {
  const { tokens, match } = file.s;
  if (mayBeChanged(file, name)) return [{ isNonNullish: false }];
  const declarations: Declaration[] = [];
  tokens.forEach((token, index) => {
    if (!isIdentifier(token, name)) return;
    if (isUntypedBinding(file, index) || isDeclaredValue(file, index))
      declarations.push({ isNonNullish: false });
  });
  const isKnown = (type: string) => isKnownName(context.names, file.path, type);
  const fromAnnotation = (start: number, end: number, isOptional: boolean): Declaration => {
    const shape = readTypeShape(tokens.slice(start, end));
    const declaration: Declaration = {
      isNonNullish:
        !isOptional &&
        !shape.isNullable &&
        !shape.isUndefinable &&
        shape.valueTypes.every(isKnown) &&
        isNonNullishType(context, shape.valueTypes),
    };
    const isPlain = shape.typeName !== undefined && shape.containers === undefined;
    if (isPlain && isKnown(shape.typeName as string)) declaration.typeName = shape.typeName as string;
    return declaration;
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] as Token;
    if (DECLARE.has(token.text) && isIdentifier(tokens[index + 1], name)) {
      const equals = findInitializer(file.s, index + 2);
      if (isPunctuation(tokens[index + 2], ":")) {
        declarations.push(
          fromAnnotation(index + 3, equals < 0 ? findExpressionEnd(file, index + 3) : equals, false),
        );
      } else if (token.text === "const" && equals >= 0) {
        const end = findExpressionEnd(file, equals + 1);
        declarations.push({ isNonNullish: isNonNullish(context, { file, start: equals + 1, end }) });
      } else declarations.push({ isNonNullish: false });
      continue;
    }
    if (!isPunctuation(token, "(") || CONTROL.has(tokens[index - 1]?.text ?? "")) continue;
    const close = match[index] ?? -1;
    if (close < 0 || readFunction(file, index, close) === undefined) continue;
    for (const parameter of readArguments({ file, start: index, end: close + 1 })) {
      const nameIndex = findParameterName(parameter);
      if (!isIdentifier(tokens[nameIndex], name)) continue;
      let cursor = nameIndex + 1;
      const isOptional = isPunctuation(tokens[cursor], "?");
      if (isOptional) cursor++;
      if (!isPunctuation(tokens[cursor], ":")) {
        declarations.push({ isNonNullish: false });
        continue;
      }
      const defaultAt = findTopLevel({ file, start: cursor + 1, end: parameter.end }, (at) =>
        isPunctuation(tokens[at], "="),
      );
      declarations.push(
        fromAnnotation(cursor + 1, defaultAt < 0 ? parameter.end : defaultAt, isOptional && defaultAt < 0),
      );
    }
  }
  return declarations;
}
