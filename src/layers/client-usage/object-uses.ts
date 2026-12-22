import type { Token } from "../persisted-enums/tokenize.js";
import { DEFAULT_EXPORT, findBoundName, findObjectPath, isObjectLiteral, OPENERS } from "./declarations.js";
import { findGenericEnd, isPunctuation, type Scan } from "./type-shape.js";

/** A name that leads to an object with client functions, or to the function that returns it. */
export type ObjectName = {
  name: string;
  /** The keys from there to the object: `["pets"]` for `api` of `api = { pets: { listPets } }`. */
  path: string[];
  /** The only file in which the name means that; missing for a name that other files may use too. */
  file?: string;
};

/** A call that loads a module (`import("./client")`, `require("./client")`), at its token in a scan of the file. */
type ModuleLoad = { s: Scan; index: number };

type ScannedFile = {
  path: string;
  /** The scans of its code, those of template holes and attributes included. */
  scans: Scan[];
  /** Words the scans do not hold. */
  unread: ReadonlySet<string>;
  /** Calls that give the file the whole module of the object. */
  loads?: readonly ModuleLoad[];
};

const wordPlaces = new WeakMap<Scan, Map<string, number[]>>();

/** Where each word stands in a scan; read once, because a client may have hundreds of objects to look for. */
function getWordPlaces(s: Scan): Map<string, number[]> {
  let places = wordPlaces.get(s);
  if (places === undefined) {
    places = new Map();
    for (const [index, token] of s.tokens.entries()) {
      if (token.kind !== "identifier") continue;
      const known = places.get(token.text);
      if (known === undefined) places.set(token.text, [index]);
      else known.push(index);
    }
    wordPlaces.set(s, places);
  }
  return places;
}

/** What one use does with the object: hand it on, or give it further names. */
type Use = "handed-on" | ObjectName[];

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);
const isOneOf = (token: Token | undefined, signs: readonly string[]) =>
  token?.kind === "punctuation" && signs.includes(token.text);
const isLink = (token: Token | undefined) => isOneOf(token, [".", "?."]);

const DECLARES = new Set(["const", "let", "var"]);
const MODIFIERS = /^(?:public|private|protected|readonly|static|declare|override|async|get|set)$/;
/** Members of a function or a promise that hand on what it gives. */
const PASSES_ON = new Set(["then", "call", "apply", "bind"]);

/** The calls of a scan that load a module by a written specifier. */
export function findModuleLoads(s: Scan): (ModuleLoad & { specifier: string })[] {
  const { tokens } = s;
  return ["import", "require"].flatMap((word) =>
    (getWordPlaces(s).get(word) ?? []).flatMap((index) => {
      const specifier = tokens[index + 2];
      const isLoad = isPunctuation(tokens[index + 1], "(") && !isLink(tokens[index - 1]);
      return isLoad && specifier?.kind === "string" && !specifier.isInterpolated
        ? [{ s, index, specifier: specifier.text }]
        : [];
    }),
  );
}

/** The innermost bracket open at `index`, or -1. */
function findOpener({ tokens, match }: Scan, index: number): number {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const start = match[cursor] ?? -1;
    if (start >= 0 && start < cursor) cursor = start;
    else if (tokens[cursor]?.kind === "punctuation" && OPENERS[(tokens[cursor] as Token).text] !== undefined)
      return cursor;
  }
  return -1;
}

/**
 * The object that holds the function named at `index` under that name, `{ createPet }` or `{ createPet: createPet }`,
 * when it has a name itself; `undefined` for any other use, such as an argument of a call.
 */
export function findNamedObject(s: Scan, index: number): { open: number; path: string[] } | undefined {
  const { tokens } = s;
  const { text } = tokens[index] as Token;
  let [first, last] = [index, index];
  if (isPunctuation(tokens[index + 1], ":") && isWord(tokens[index + 2], text)) last = index + 2;
  else if (isPunctuation(tokens[index - 1], ":") && isWord(tokens[index - 2], text)) first = index - 2;
  if (!isOneOf(tokens[first - 1], ["{", ","]) || !isOneOf(tokens[last + 1], ["}", ","])) return undefined;
  const open = findOpener(s, first);
  if (!isPunctuation(tokens[open], "{")) return undefined;
  if (!isObjectLiteral(s, open) && !isWord(tokens[open - 1], "default")) return undefined;
  const path = findObjectPath(s, open);
  return path && { open, path };
}

/** Whether the name at `index` stands in an `import` or `export` list, and in which. */
function findModuleClause({ tokens }: Scan, index: number): "import" | "export" | undefined {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const token = tokens[cursor] as Token;
    if (isWord(token, "import") || isWord(token, "export")) return token.text as "import" | "export";
    if (isWord(token) ? DECLARES.has(token.text) || token.text === "return" : !isOneOf(token, ["{", ","]))
      return undefined;
    if (token.text === "default" && isWord(tokens[cursor - 1], "export")) return undefined;
    if (["function", "class", "interface", "enum"].includes(token.text)) return undefined;
  }
  return undefined;
}

/** Whether the `=` at `index` gives a value: not a part of `==`, `!=`, `<=` or `+=`. */
const isGiven = ({ tokens }: Scan, index: number) =>
  isPunctuation(tokens[index], "=") &&
  !isPunctuation(tokens[index + 1], "=") &&
  !isOneOf(tokens[index - 1], ["=", "!", "<", ">", "+", "-", "*", "/", "|", "&", "?"]);

/** Whether an expression that ends before `index` is a whole value: nothing is done with it but the assignment. */
function isValueEnd({ tokens }: Scan, index: number): boolean {
  const token = tokens[index];
  if (token === undefined || isOneOf(token, [";", ",", "}"])) return true;
  if (!isWord(token) || ["as", "satisfies", "in", "instanceof"].includes(token.text)) return false;
  return token.line > (tokens[index - 1] as Token).line;
}

/** The names that a pattern `{ pets, pets: { listPets }, pets: api }` gives an object at the end of `path`. */
function readPattern(s: Scan, open: number, path: readonly string[]): Use {
  const { tokens, match } = s;
  const close = match[open] ?? -1;
  if (close < 0) return "handed-on";
  const [key, ...rest] = path;
  const names: ObjectName[] = [];
  for (let index = open + 1; index < close; index++) {
    const token = tokens[index] as Token;
    const isStart = isOneOf(tokens[index - 1], ["{", ","]);
    // `...others` and `[name]: load` give members under names that nobody writes.
    if (isStart && token.kind === "punctuation") return "handed-on";
    const value = tokens[index + 2];
    if (isStart && key !== undefined && token.text === key) {
      if (!isPunctuation(tokens[index + 1], ":")) names.push({ name: key, path: rest });
      else if (isWord(value)) names.push({ name: (value as Token).text, path: rest });
      else {
        const inner = isPunctuation(value, "{") ? readPattern(s, index + 2, rest) : "handed-on";
        if (inner === "handed-on") return inner;
        names.push(...inner);
      }
    }
    if (OPENERS[token.text] !== undefined && token.kind === "punctuation")
      index = Math.max(index, match[index] ?? index);
  }
  return names;
}

/** The `{` of the pattern in which the name at `index` stands as a key: `const { petApi: pets } = ...`. */
function findPattern(s: Scan, index: number): number | undefined {
  const open = findOpener(s, index);
  const isPattern = isPunctuation(s.tokens[open], "{") && isGiven(s, (s.match[open] ?? -2) + 1);
  return isPattern ? open : undefined;
}

/** Whether the name at `index` is a parameter of an arrow function: `(m) =>`, `m =>` or `({ petApi }) =>`. */
function isArrowParameter(s: Scan, index: number): boolean {
  const { tokens, match } = s;
  if (isPunctuation(tokens[index + 1], "=>")) return true;
  if (!isOneOf(tokens[index - 1], ["(", "{", ",", ":"]) || !isOneOf(tokens[index + 1], [")", "}", ","]))
    return false;
  let open = findOpener(s, index);
  if (isPunctuation(tokens[open], "{") && isOneOf(tokens[open - 1], ["(", ","])) open = findOpener(s, open);
  return isPunctuation(tokens[open], "(") && isPunctuation(tokens[(match[open] ?? -2) + 1], "=>");
}

/** The names that the callback of `.then((m) => ...)`, whose `(` is at `open`, gives the object at the end of `path`. */
function readCallback(s: Scan, open: number, path: string[]): Use {
  const { tokens, match } = s;
  const start = isWord(tokens[open + 1], "async") ? open + 2 : open + 1;
  const isList = isPunctuation(tokens[start], "(");
  const parameter = isList ? start + 1 : start;
  const end = isPunctuation(tokens[parameter], "{") ? (match[parameter] ?? -2) + 1 : parameter + 1;
  const arrow = isList ? end + 1 : end;
  const isArrow = isPunctuation(tokens[arrow], "=>") && (!isList || isPunctuation(tokens[end], ")"));
  if (!isPunctuation(tokens[open], "(") || !isArrow) return "handed-on";
  if (isWord(tokens[parameter])) return [{ name: (tokens[parameter] as Token).text, path, file: "" }];
  const names = readPattern(s, parameter, path);
  return names === "handed-on" ? names : names.map((item) => ({ ...item, file: "" }));
}

/** What the code does with the object behind the name at `index`; an empty list when it only reads members by name. */
function readUse(s: Scan, index: number, { path, isClient }: { path: string[]; isClient: boolean }): Use {
  const { tokens, match } = s;
  const { text } = tokens[index] as Token;
  const [before, after] = [tokens[index - 1], tokens[index + 1]];
  // `import * as api`
  if (isWord(before, "as") && isPunctuation(tokens[index - 2], "*")) return [];
  const clause = findModuleClause(s, index);
  if (clause !== undefined) {
    if (isWord(before, "as")) return [];
    const given = isWord(after, "as") ? (tokens[index + 2]?.text ?? "") : text;
    if (clause === "import") return given === text ? [] : [{ name: given, path, file: "" }];
    if (given !== "default") return [{ name: given, path }];
    return isClient ? [{ name: DEFAULT_EXPORT, path }] : "handed-on";
  }
  if (isWord(before, "typeof") || isWord(before, "function") || DECLARES.has(before?.text ?? "")) return [];
  const isStart =
    before === undefined || isOneOf(before, ["{", "}", ";", ","]) || MODIFIERS.test(before.text);
  const colon = isOneOf(after, ["?", "!"]) ? index + 2 : index + 1;
  if (isStart && isPunctuation(tokens[colon], ":")) {
    // The key of an object, of a type or of a pattern, or a field with a type.
    const pattern = findPattern(s, index);
    return pattern === undefined ? [] : readPattern(s, pattern, [text, ...path]);
  }
  if (isOneOf(before, ["{", ","]) && isOneOf(after, ["}", ",", "="]) && findPattern(s, index) !== undefined)
    return [];
  // The name that a pattern gives: `const { petApi: pets } = ...`.
  if (isPunctuation(before, ":") && isOneOf(after, ["}", ",", "="]) && findPattern(s, index) !== undefined)
    return [];
  if (isGiven(s, index + 1) || isArrowParameter(s, index)) return [];
  if (isStart && isPunctuation(after, "(")) {
    const next = tokens[(match[index + 1] ?? -2) + 1];
    // The declaration of a method.
    if (isPunctuation(next, "{") || isPunctuation(next, ":")) return [];
  }

  let start = index;
  while (isLink(tokens[start - 1])) {
    // `...petApi`
    if (isPunctuation(tokens[start - 1], ".") && isPunctuation(tokens[start - 2], ".")) return "handed-on";
    start -= 2;
    if (isPunctuation(tokens[start], "!")) start--;
    if (isOneOf(tokens[start], [")", "]"])) {
      start = match[start] ?? start;
      if (isWord(tokens[start - 1]) && !isWord(tokens[start - 1], "await")) start--;
    }
    if (start <= 0) return "handed-on";
  }
  const left = [...path];
  let cursor = index + 1;
  for (;;) {
    const generic = isPunctuation(tokens[cursor], "<") ? findGenericEnd(tokens, cursor) + 1 : cursor;
    if (isPunctuation(tokens[cursor], "!") && !isPunctuation(tokens[cursor + 1], "=")) cursor++;
    else if (isPunctuation(tokens[generic], "(")) cursor = (match[generic] ?? tokens.length) + 1;
    else if (isPunctuation(tokens[cursor], "?.") && isOneOf(tokens[cursor + 1], ["(", "["])) cursor++;
    else if (isLink(tokens[cursor]) || isPunctuation(tokens[cursor], "[")) {
      const isKey = !isLink(tokens[cursor]);
      const member = tokens[cursor + 1];
      const isNamed = isKey
        ? member?.kind === "string" && !member.isInterpolated && isPunctuation(tokens[cursor + 2], "]")
        : isWord(member);
      if (isWord(member, "then") && !isKey) return readCallback(s, cursor + 2, left);
      if (!isNamed || PASSES_ON.has((member as Token).text)) return "handed-on";
      if (left[0] !== (member as Token).text) return [];
      left.shift();
      cursor += isKey ? 3 : 2;
    } else break;
  }

  let at = start - 1;
  while (isWord(tokens[at], "await") || isWord(tokens[at], "new")) at--;
  if (!isValueEnd(s, cursor)) return "handed-on";
  if (isWord(tokens[at], "default") && isWord(tokens[at - 1], "export"))
    return isClient ? [{ name: DEFAULT_EXPORT, path: left }] : "handed-on";
  if (!isGiven(s, at)) return "handed-on";
  const isOwn = (declared: number) => DECLARES.has(tokens[declared]?.text ?? "");
  const scope = (declared: number) =>
    isOwn(declared) && !isWord(tokens[declared - 1], "export") ? { file: "" } : {};
  if (isPunctuation(tokens[at - 1], "}")) {
    const open = match[at - 1] ?? -1;
    const names = open < 0 ? "handed-on" : readPattern(s, open, left);
    return names === "handed-on" ? names : names.map((item) => ({ ...item, ...scope(open - 1) }));
  }
  const bound = findBoundName(s, at);
  if (bound !== undefined) return [{ name: (tokens[bound] as Token).text, path: left, ...scope(bound - 1) }];
  const isOfThis = isLink(tokens[at - 2]) && isWord(tokens[at - 3], "this");
  return isOfThis ? [{ name: (tokens[at - 1] as Token).text, path: left }] : "handed-on";
}

/**
 * Follows the names of an object through the files, with every name that code gives it on the way. The object
 * `isHandedOn` when some code does anything else with it than read a member by its name: an argument, a spread, a
 * member read by a key, or a use the reader does not know. Code that gets it may call every member. `modulePath` is the
 * way to the object from the module that `loads` give.
 */
export function findObjectUses(
  files: readonly ScannedFile[],
  start: readonly ObjectName[],
  { isClient, modulePath = [] }: { isClient: boolean; modulePath?: string[] },
): { names: ObjectName[]; isHandedOn: boolean } {
  const names: ObjectName[] = [];
  const seen = new Set<string>();
  const add = (item: ObjectName) => {
    const key = JSON.stringify([item.name, item.path, item.file]);
    if (!seen.has(key)) names.push(item);
    seen.add(key);
  };
  start.forEach(add);
  for (const { path: file, loads = [] } of files) {
    for (const { s, index } of loads) {
      const use = readUse(s, index, { path: modulePath, isClient });
      if (use === "handed-on") return { names, isHandedOn: true };
      for (const item of use) add("file" in item ? { ...item, file } : item);
    }
  }
  // The list goes on with what is added to it.
  for (const { name, path, file } of names) {
    for (const { path: at, scans, unread } of files) {
      if (file !== undefined && file !== at) continue;
      if (unread.has(name)) return { names, isHandedOn: true };
      for (const s of scans) {
        for (const index of getWordPlaces(s).get(name) ?? []) {
          const use = readUse(s, index, { path, isClient });
          if (use === "handed-on") return { names, isHandedOn: true };
          for (const item of use) add("file" in item ? { ...item, file: at } : item);
        }
      }
    }
  }
  return { names, isHandedOn: false };
}
