import type { Token } from "../persisted-enums/tokenize.js";
import { isPunctuation, type Scan } from "./type-shape.js";

const OPENERS = new Set(["(", "[", "{"]);
const VARIABLES = new Set(["const", "let", "var"]);
const CONVERSIONS = new Set(["as", "satisfies"]);
/** Punctuation a key of an object or a type follows; a modifier or a line break may stand there too. */
const KEY_AFTER = new Set(["{", ",", ";", "}"]);
/** Operators of a compound assignment before its `=`; the tokenizer splits `??=` and `**=` into characters. */
const COMPOUND = new Set(["+", "-", "*", "/", "%", "&", "|", "^", "?", "<<", ">>"]);
/** `Object` and `Reflect` calls that change their first argument. */
const CHANGING_CALLS = new Set([
  "Object.assign",
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.setPrototypeOf",
  "Reflect.set",
  "Reflect.defineProperty",
  "Reflect.deleteProperty",
]);
/** Calls that only read the object they are given. */
const READING_CALL =
  /^(?:console\.\w+|JSON\.stringify|Object\.(?:keys|values|entries)|structuredClone|if|while)$/;

const isWord = (token: Token | undefined, text: string) =>
  token?.kind === "identifier" && token.text === text;

const isOneOf = (token: Token | undefined, texts: ReadonlySet<string>) =>
  token?.kind === "punctuation" && texts.has(token.text);

const isSpread = (s: Scan, index: number) =>
  isPunctuation(s.tokens[index - 1], ".") && isPunctuation(s.tokens[index - 2], ".");

/** Whether the identifier at `index` is read from another value (`form.days`), so it names no variable. */
function isMember(s: Scan, index: number): boolean {
  const before = s.tokens[index - 1];
  return (isPunctuation(before, ".") && !isSpread(s, index)) || isPunctuation(before, "?.");
}

/** The index of the innermost bracket of any kind that is open at `index`; -1 at the top level. */
function findOpener(s: Scan, index: number): number {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const close = s.match[cursor] ?? -1;
    if (close >= 0 && close < cursor) cursor = close;
    else if (isOneOf(s.tokens[cursor], OPENERS)) return cursor;
  }
  return -1;
}

/** Whether the `=` at `index` assigns: not the first character of `==`. */
const isAssignment = (s: Scan, index: number) =>
  isPunctuation(s.tokens[index], "=") &&
  !isPunctuation(s.tokens[index + 1], "=") &&
  !isPunctuation(s.tokens[index - 1], "=") &&
  !isPunctuation(s.tokens[index - 1], "!");

/** Whether the `<` at `index` opens a JSX tag: right after a value it compares (`a < b`). */
function isTagStart(s: Scan, index: number): boolean {
  const before = s.tokens[index - 1];
  if (!isPunctuation(s.tokens[index], "<")) return false;
  if (before?.kind === "punctuation") return !isPunctuation(before, ")") && !isPunctuation(before, "]");
  return before === undefined || isWord(before, "return") || isWord(before, "default");
}

/**
 * Whether the identifier at `index` is an attribute of a JSX tag (`<Form days={days}`): only attributes, spreads and
 * the name of the tag stand between it and the `<`.
 */
function isJsxAttribute(s: Scan, index: number): boolean {
  const { tokens, match } = s;
  const value = tokens[index + 2];
  if (!isPunctuation(tokens[index + 1], "=") || (value?.kind !== "string" && !isPunctuation(value, "{"))) {
    return false;
  }
  let cursor = index - 1;
  while (cursor >= 0) {
    const token = tokens[cursor] as Token;
    if (isPunctuation(token, "}")) {
      const open = match[cursor] ?? -1;
      if (open < 0) return false;
      if (isPunctuation(tokens[open - 1], "=")) cursor = open - 2;
      else if (isPunctuation(tokens[open + 1], ".")) cursor = open - 1;
      else return false;
    } else if (token.kind === "string") {
      if (!isPunctuation(tokens[cursor - 1], "=")) return false;
      cursor -= 2;
    } else if (token.kind === "identifier") {
      const before = tokens[cursor - 1];
      if (isPunctuation(before, "<")) return isTagStart(s, cursor - 1);
      // The parts of `<Form.Item` and of `aria-label`.
      cursor -= isPunctuation(before, ".") || isPunctuation(before, "-") ? 2 : 1;
    } else return false;
  }
  return false;
}

/** Whether the identifier at `index` is the key of an object or a type (`days: 1`, `days?: string`), not a variable. */
function isKey(s: Scan, index: number): boolean {
  const { tokens } = s;
  const isOptional = isPunctuation(tokens[index + 1], "?") && isPunctuation(tokens[index + 2], ":");
  if (!isOptional && !isPunctuation(tokens[index + 1], ":")) return false;
  // `c ? days : x` reads the variable, `(days: string)` declares one.
  const before = tokens[index - 1];
  const isStart =
    before?.kind === "identifier" ||
    isOneOf(before, KEY_AFTER) ||
    (before !== undefined && before.line < (tokens[index] as Token).line && !isPunctuation(before, "?"));
  return isStart && isPunctuation(tokens[findOpener(s, index)], "{");
}

/** The index after `name`, `name.a[b]!.c` or `(name as T).a`, and the member names on the way. */
function readChain(s: Scan, index: number): { end: number; members: string[]; isComputed: boolean } {
  const { tokens, match } = s;
  let cursor = index + 1;
  const isCast =
    isPunctuation(tokens[index - 1], "(") &&
    tokens[cursor]?.kind === "identifier" &&
    CONVERSIONS.has((tokens[cursor] as Token).text);
  if (isCast) cursor = (match[index - 1] ?? index) + 1;
  const members: string[] = [];
  let isComputed = false;
  for (;;) {
    const next = tokens[cursor + 1];
    if (isPunctuation(tokens[cursor], "!") && (isPunctuation(next, ".") || isPunctuation(next, "["))) {
      cursor++;
    } else if (
      (isPunctuation(tokens[cursor], ".") || isPunctuation(tokens[cursor], "?.")) &&
      next?.kind === "identifier"
    ) {
      members.push(next.text);
      cursor += 2;
    } else if (isPunctuation(tokens[cursor], "[") && (match[cursor] ?? -1) > cursor) {
      isComputed = true;
      cursor = (match[cursor] as number) + 1;
    } else return { end: cursor, members, isComputed };
  }
}

/** Whether the identifier at `index` stands in a pattern that is assigned to: `({ days } = next)`, `[days] = next`. */
function isAssignedPattern(s: Scan, index: number): boolean {
  let open = findOpener(s, index);
  while (open >= 0 && !isPunctuation(s.tokens[open], "(")) {
    const before = s.tokens[open - 1];
    // `labels[days] = x` only reads the name; `const x: { days: T } = y` holds it in a type.
    const isRead =
      isPunctuation(s.tokens[open], "[") &&
      (before?.kind === "identifier" || isPunctuation(before, ")") || isPunctuation(before, "]"));
    if (isRead) return false;
    if (isAssignment(s, (s.match[open] ?? -2) + 1)) return true;
    open = findOpener(s, open);
  }
  return false;
}

/**
 * Whether the identifier at `index` writes to the variable of that name or to a member of it: an assignment of any
 * kind, `++`, `delete`, a destructuring target, the target of `for (x of ...)` or of `Object.assign`. A declaration
 * (`const days = ...`) is none.
 */
function isWrite(s: Scan, index: number): boolean {
  const { tokens } = s;
  const before = tokens[index - 1];
  if (isMember(s, index) || isKey(s, index)) return false;
  if (before?.kind === "identifier" && (VARIABLES.has(before.text) || before.text === "type")) return false;
  const { end } = readChain(s, index);
  if (isAssignment(s, end)) return !isJsxAttribute(s, index);
  if (isOneOf(tokens[end], COMPOUND)) {
    let cursor = end + 1;
    if (isOneOf(tokens[cursor], COMPOUND)) cursor++;
    if (isAssignment(s, cursor)) return true;
  }
  const isStep = (first: number) =>
    ["+", "-"].some((sign) => isPunctuation(tokens[first], sign) && isPunctuation(tokens[first + 1], sign));
  if (isStep(end) || isStep(index - 2)) return true;
  const start = isPunctuation(before, "(") ? index - 2 : index - 1;
  if (isWord(tokens[start], "delete")) return true;
  if (isPunctuation(before, "(")) {
    if (CHANGING_CALLS.has(readCallee(s, index - 1))) return true;
    const isLoop = isWord(tokens[index - 2], "for") || isWord(tokens[index - 3], "for");
    if (isLoop && (isWord(tokens[end], "of") || isWord(tokens[end], "in"))) return true;
  }
  return isAssignedPattern(s, index);
}

/** The name in front of the `(` at `open`, with the object it is read from: `updatePet`, `JSON.stringify`. */
function readCallee(s: Scan, open: number): string {
  const { tokens } = s;
  const name = tokens[open - 1];
  if (name?.kind !== "identifier") return "";
  const owner = tokens[open - 3];
  return isMember(s, open - 1) && owner?.kind === "identifier" ? `${owner.text}.${name.text}` : name.text;
}

/** Whether any use of the variable `name` writes to it or to a member of it. */
export function isWritten(s: Scan, name: string): boolean {
  return s.tokens.some((token, index) => isWord(token, name) && isWrite(s, index));
}

/**
 * The first token between `start` and `end` that writes to the variable `name` or to a member of it; with `members`
 * only a write to one of these or to the variable itself.
 */
export function findWrite(
  s: Scan,
  uses: { name: string; start: number; end: number; members?: ReadonlySet<string> | undefined },
): number | undefined {
  for (let index = uses.start; index < uses.end; index++) {
    if (!isWord(s.tokens[index], uses.name) || !isWrite(s, index)) continue;
    const [member] = readChain(s, index).members;
    if (uses.members === undefined || member === undefined || uses.members.has(member)) return index;
  }
  return undefined;
}

type ObjectUses = {
  name: string;
  /** Tokens `[start, end)` where `name` means the object. */
  start: number;
  end: number;
  /** The token that declares it, and the one that hands it to the call that is followed. */
  declared: number;
  use: number;
  /**
   * The members from the object down to the property that must stay as the literal sets it; without them any member
   * may matter.
   */
  path?: readonly string[];
};

/**
 * The first use of an object that may change what its literal set at `path`: anything but the call that is followed,
 * a read of a member, a shallow copy (`{ ...body }`), a test and the calls known to read only. An object that is
 * passed on, returned, stored under another name or declared again in the scope may be changed elsewhere.
 */
export function findPossibleChange(s: Scan, uses: ObjectUses): number | undefined {
  const { tokens } = s;
  const call = s.paren[uses.use] ?? -1;
  const callee = readCallee(s, call);
  for (let index = uses.start; index < uses.end; index++) {
    if (!isWord(tokens[index], uses.name) || index === uses.use || index === uses.declared) continue;
    if (isMember(s, index) || isKey(s, index) || isJsxAttribute(s, index)) continue;
    if (isWrite(s, index)) return index;
    // The followed call may take the object twice (`post(url, pet, { data: pet })`), but not through another call.
    if (call >= uses.start && s.paren[index] === call) continue;
    if (!isHarmless(s, { index, callee, path: uses.path })) return index;
  }
  return undefined;
}

type Use = { index: number; callee: string; path: readonly string[] | undefined };

function isHarmless(s: Scan, { index, callee, path }: Use): boolean {
  const { tokens } = s;
  const before = tokens[index - 1];
  const after = tokens[index + 1];
  if (isWord(before, "typeof") || isComparison(s, index)) return true;
  if (isSpread(s, index)) return path?.length === 1 && isEnd(after);
  const { members, isComputed, end } = readChain(s, index);
  if (end > index + 1) {
    // Without a path the member is read when it goes into a text or a comparison, not when a call may get an object.
    if (path === undefined) return !isComputed && isReadOnly(s, index, end);
    // `body.schedule` hands on the object that holds `schedule.times`.
    const isAbove = members.length < path.length && members.every((name, at) => name === path[at]);
    return isComputed ? path.length === 1 : !isAbove;
  }
  if (isPunctuation(before, "!")) return true;
  const open = s.paren[index] ?? -1;
  const isArgument =
    findOpener(s, index) === open && open >= 0 && (index === open + 1 || isPunctuation(before, ","));
  if (!isArgument || !isEnd(after)) return false;
  const called = readCallee(s, open);
  return called !== "" && (called === callee || READING_CALL.test(called));
}

const isEnd = (token: Token | undefined) => [")", ",", "}", "]"].some((text) => isPunctuation(token, text));

/** Whether the identifier at `index` is compared: `pet === undefined`, `null != pet`. */
function isComparison({ tokens }: Scan, index: number): boolean {
  const isEqualityAt = (at: number) =>
    isPunctuation(tokens[at + 1], "=") && (isPunctuation(tokens[at], "=") || isPunctuation(tokens[at], "!"));
  return isEqualityAt(index + 1) || isEqualityAt(index - 2);
}

/** Calls that make a text of their argument. */
const TEXT_CALL = /^(?:String|encodeURIComponent|encodeURI|Number|JSON\.stringify|console\.\w+)$/;

/** Whether the value of `name.member` that ends before `end` is only read: joined to a text, compared, or converted. */
function isReadOnly(s: Scan, index: number, end: number): boolean {
  const { tokens } = s;
  if (isPunctuation(tokens[index - 1], "+") || isPunctuation(tokens[end], "+")) return true;
  if (isComparison(s, end - 1)) return true;
  const open = findOpener(s, index);
  // The value of a key of the request (`params: { id: args.id }`) keeps what the member holds as it is.
  if (isPunctuation(tokens[index - 1], ":") && isPunctuation(tokens[open], "{")) return true;
  return isPunctuation(tokens[open], "(") && TEXT_CALL.test(readCallee(s, open));
}
