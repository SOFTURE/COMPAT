import type { Token } from "../persisted-enums/tokenize.js";
import { findInitializer } from "./declarations.js";
import type { File, SentSite } from "./find-sent-literals.js";
import type { NameResolver } from "./module-names.js";
import { isPlainString } from "./read-typescript-client.js";
import { isPunctuation, type Scan } from "./type-shape.js";

/** A member read by a key that is no literal: `api[name]`. */
type KeyedRead = {
  /** The index of the name the member is read from: `api` of `api[name]`, `lib.api[name]` and `(api as any)[name]`. */
  owner: number | undefined;
  isCalled: boolean;
};

/** What a name read from the code may stand for. */
type Search = {
  files: readonly File[];
  names: NameResolver;
  /** The file whose functions are looked for. */
  target: string;
};

type ClientSearch = Search & {
  /** The client functions. */
  functions: ReadonlySet<string>;
  /** Objects of the client that hold them: `petClient`. */
  objects: ReadonlySet<string>;
  /** The types of the client, its classes among them. */
  types: ReadonlySet<string>;
};

/** Objects of the platform, whose members are no client functions: `console[level](text)`. */
const PLATFORM = new Set(
  "Array Date Intl JSON Math Number Object Promise Reflect String console document localStorage performance process sessionStorage window".split(
    " ",
  ),
);
const PASSES_ON = new Set(["call", "apply", "bind"]);
const NO_VALUE = new Set(["return", "of", "in", "case", "await", "typeof", "yield", "default"]);

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);

const isLink = (token: Token | undefined) => isPunctuation(token, ".") || isPunctuation(token, "?.");

/** Whether the name at `index` is read from another value: `client` of `this.client`, but not of `...client`. */
const isMember = ({ tokens }: Scan, index: number) =>
  isPunctuation(tokens[index - 1], "?.") ||
  (isPunctuation(tokens[index - 1], ".") && !isPunctuation(tokens[index - 2], "."));

/** The index of the value the `[` at `open` reads a member of; -1 when it opens an array, a type or a pattern. */
function findReadValue({ tokens }: Scan, open: number): number {
  let cursor = open - 1;
  while (isPunctuation(tokens[cursor], "?.") || isPunctuation(tokens[cursor], "!")) cursor--;
  const token = tokens[cursor];
  const isValue =
    token?.kind === "punctuation" ? [")", "]"].includes(token.text) : !NO_VALUE.has(token?.text ?? "return");
  return isValue ? cursor : -1;
}

function readKeyedReads(s: Scan): KeyedRead[] {
  const { tokens, match } = s;
  const reads: KeyedRead[] = [];
  tokens.forEach((token, open) => {
    const close = isPunctuation(token, "[") ? (match[open] ?? -1) : -1;
    const isLiteral = close === open + 2 && ["string", "number"].includes(tokens[open + 1]?.kind ?? "");
    if (close <= open + 1 || (isLiteral && tokens[open + 1]?.isInterpolated !== true)) return;
    const value = findReadValue(s, open);
    if (value < 0) return;
    let owner: number | undefined = isWord(tokens[value]) ? value : undefined;
    if (isPunctuation(tokens[value], ")")) {
      const start = match[value] ?? value;
      if (tokens.slice(start, value).some((part) => isWord(part, "typeof"))) return;
      const isCast = value === start + 2 || ["as", "satisfies"].includes(tokens[start + 2]?.text ?? "");
      if (isCast && isWord(tokens[start + 1])) owner = start + 1;
    }
    let after = close + 1;
    if (isPunctuation(tokens[after], "!")) after++;
    const isPassedOn = isLink(tokens[after]) && PASSES_ON.has(tokens[after + 1]?.text ?? "");
    if (isPunctuation(tokens[after], "?.")) after++;
    reads.push({ owner, isCalled: isPassedOn || isPunctuation(tokens[after], "(") });
  });
  return reads;
}

/** Whether the file gives `name` an object or an array that writes out all it holds. */
function isWrittenOut({ s }: File, name: string): boolean {
  const { tokens, match } = s;
  return tokens.some((token, index) => {
    if (!isWord(token, name) || isLink(tokens[index - 1])) return false;
    const open = findInitializer(s, index + 1) + 1;
    const close = open > 0 ? (match[open] ?? -1) : -1;
    if (close < 0 || !(isPunctuation(tokens[open], "{") || isPunctuation(tokens[open], "["))) return false;
    for (let cursor = open + 1; cursor < close; cursor++) {
      const part = tokens[cursor] as Token;
      if (isPunctuation(part, ".") && isPunctuation(tokens[cursor + 1], ".")) return false;
      if (part.kind === "punctuation" && "([{".includes(part.text)) {
        cursor = Math.max(cursor, match[cursor] ?? cursor);
      }
    }
    // `{ ... }.api` and `[...].map(...)` are not what they start with.
    const end = tokens[close + 1];
    return end?.kind !== "punctuation" || [";", ",", "}", ")"].includes(end.text);
  });
}

/** Whether the name at `index` stands for its whole object: passed on, spread or iterated, not read by a member. */
function isWholeUse(s: Scan, index: number): boolean {
  const [before, after] = [s.tokens[index - 1], s.tokens[index + 1]];
  if (isLink(after) || isPunctuation(after, "[") || isWord(before, "typeof")) return false;
  const isKey = isPunctuation(after, ":") && ["{", ","].some((sign) => isPunctuation(before, sign));
  return !isKey && !isMember(s, index);
}

/** Whether the code reads members of the module at `target` by a key, or hands the whole module on. */
export function isReadByKey({ files, names, target }: Search): boolean {
  return files.some((file) => {
    const { tokens } = file.s;
    const leads = (index: number) =>
      !isMember(file.s, index) && names.leadsTo(file.path, (tokens[index] as Token).text, target) === "read";
    // Code the scan lost may read the module in any way.
    const isLost = (name: string) => names.leadsTo(file.path, name, target) === "read";
    if (file.doubtLine !== undefined && [...file.hidden].some(isLost)) return true;
    if (readKeyedReads(file.s).some(({ owner }) => owner !== undefined && leads(owner))) return true;
    return tokens.some(
      (token, index) =>
        isWord(token) &&
        !names.isInModuleClause(file.path, index) &&
        isWholeUse(file.s, index) &&
        leads(index),
    );
  });
}

/** Whether some code may call a client function without writing its name as code: `api[name](...)`. */
function mayCallByKey(search: ClientSearch): boolean {
  const { files, names, target, functions, objects, types } = search;
  /** Names some code reads a client function from (`api` of `api.listPets`), or gives a client to. */
  const clients = new Set<string>();
  for (const { s } of files) {
    s.tokens.forEach((token, index) => {
      if (!isWord(token)) return;
      const owner = s.tokens[index - 2];
      if (functions.has(token.text) && isLink(s.tokens[index - 1]) && isWord(owner)) {
        clients.add((owner as Token).text);
      }
      const isMade = types.has(token.text) && isWord(s.tokens[index - 1], "new");
      if (isMade && isPunctuation(s.tokens[index - 2], "=") && isWord(s.tokens[index - 3])) {
        clients.add((s.tokens[index - 3] as Token).text);
      }
    });
  }
  const mayRead = (file: File, { owner, isCalled }: KeyedRead): boolean => {
    if (owner === undefined) return isCalled;
    const { tokens } = file.s;
    const name = (tokens[owner] as Token).text;
    const isRoot = !isMember(file.s, owner);
    if (isRoot) {
      const lead = names.leadsTo(file.path, name, target);
      if (lead !== undefined) return lead !== "elsewhere";
      if (PLATFORM.has(name) && !names.isBound(file.path, name)) return false;
    }
    if (clients.has(name) || (objects.has(name) && names.isBound(file.path, name))) return true;
    if (!isCalled || isWrittenOut(file, name)) return false;
    if (!isRoot) return true;
    const declaring = files.find(({ path }) => path === names.findDeclaringFile(file.path, name));
    return !(declaring !== undefined && isWrittenOut(declaring, name)) && !names.isInstalled(file.path, name);
  };
  if (isReadByKey(search)) return true;
  return files.some((file) => {
    if (readKeyedReads(file.s).some((read) => mayRead(file, read))) return true;
    return file.s.tokens.some(
      (token, index) =>
        objects.has(token.text) &&
        isWord(token) &&
        !names.isInModuleClause(file.path, index) &&
        names.isImportOf(file.path, token.text, target) &&
        isWholeUse(file.s, index),
    );
  });
}

const NAME = /^[A-Za-z_$][\w$]*$/;

/** Every string that is a name, with the first place that holds it; the module of an import is none. */
export function readTextNames(files: readonly File[]): Map<string, SentSite> {
  const found = new Map<string, SentSite>();
  for (const { path, s } of files) {
    s.tokens.forEach((token, index) => {
      if (!isPlainString(token) || !NAME.test(token.text) || isWord(s.tokens[index - 1], "from")) return;
      if (!found.has(token.text)) found.set(token.text, { path, line: token.line });
    });
  }
  return found;
}

/**
 * The client functions that the code may call by a name written as a string, in any of its files: `useApi("listPets")`
 * where another file calls `api[name]()`. None when no code reads a member that may be a client function by a key.
 */
export function findTextCalls(search: ClientSearch): Map<string, SentSite> {
  if (!mayCallByKey(search)) return new Map();
  return new Map([...readTextNames(search.files)].filter(([name]) => search.functions.has(name)));
}
