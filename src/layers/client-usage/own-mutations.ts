import type { Token } from "../persisted-enums/tokenize.js";
import { findBoundName, findListEnd, skipGenericBackwards } from "./declarations.js";
import { countClosedAngles, isPunctuation, type Scan } from "./type-shape.js";

/** The functions of a mutation that send its body. */
export const MUTATE: ReadonlySet<string> = new Set(["mutate", "mutateAsync"]);
const DECLARE = new Set(["const", "let", "var"]);

type FunctionNode = { open: number; bodyEnd: number };

/** The hook that holds the mutation, and what tells the functions around a token, innermost first. */
type Hook = {
  s: Scan;
  node: FunctionNode;
  findFunctions(index: number): FunctionNode[];
  /** Whether a name also occurs where the scan holds no code. */
  isLost(name: string): boolean;
};

const isWord = (token: Token | undefined, text?: string) =>
  token?.kind === "identifier" && (text === undefined || token.text === text);

const isOneOf = (token: Token | undefined, texts: string[]) =>
  texts.some((text) => isPunctuation(token, text));

const isSpread = ({ tokens }: Scan, index: number) =>
  isPunctuation(tokens[index - 1], ".") && isPunctuation(tokens[index - 2], ".");

/** The uses of a variable in the hook besides its declaration; a member and a key of that name are none. */
function findUses({ s, node }: Hook, declared: number): number[] {
  const { tokens } = s;
  const name = (tokens[declared] as Token).text;
  const uses: number[] = [];
  for (let index = node.open; index < node.bodyEnd; index++) {
    if (index === declared || !isWord(tokens[index], name)) continue;
    const before = tokens[index - 1];
    if (isPunctuation(before, "?.") || (isPunctuation(before, ".") && !isSpread(s, index))) continue;
    if (isOneOf(before, ["{", ","]) && isPunctuation(tokens[index + 1], ":")) continue;
    uses.push(index);
  }
  return uses;
}

/** Whether the tokens `[start, end)` are an item of the list a hook compares: `useCallback(save, [mutate])`. */
function isDependency({ tokens, match }: Scan, start: number, end: number): boolean {
  let open = start - 1;
  while (open >= 0 && !isOneOf(tokens[open], ["[", "(", "{", ";"])) open--;
  if (!isPunctuation(tokens[open], "[") || !isPunctuation(tokens[open - 1], ",")) return false;
  const close = match[open] ?? -1;
  const after = isPunctuation(tokens[close + 1], ",") ? close + 2 : close + 1;
  return (
    isOneOf(tokens[start - 1], ["[", ","]) &&
    isOneOf(tokens[end], ["]", ","]) &&
    isPunctuation(tokens[after], ")")
  );
}

/** The index of the variable that the value at `start` initializes, when it is all of the value; -1 for none. */
function findVariable(s: Scan, start: number): number {
  const name = isPunctuation(s.tokens[start - 1], "=") ? findBoundName(s, start - 1) : undefined;
  return name !== undefined && DECLARE.has(s.tokens[name - 1]?.text ?? "") ? name : -1;
}

/** Whether the value that starts at `start` is what the hook returns, directly, through a variable or `useMemo`. */
function isResult(hook: Hook, start: number, depth = 0): boolean {
  const { s, node, findFunctions } = hook;
  const { tokens, paren } = s;
  if (depth > 3) return false;
  let before = start - 1;
  while (isPunctuation(tokens[before], "(") && !isWord(tokens[before - 1])) before--;
  if (isPunctuation(tokens[before], "(") && isWord(tokens[before - 1], "return")) before--;
  if (isWord(tokens[before], "return") || isPunctuation(tokens[before], "=>")) {
    const [around] = findFunctions(start);
    if (around === undefined) return false;
    if (around.open === node.open) return true;
    const call = paren[around.open] ?? -1;
    return isWord(tokens[call - 1], "useMemo") && isResult(hook, call - 1, depth + 1);
  }
  const variable = findVariable(s, start);
  if (variable < 0) return false;
  const uses = findUses(hook, variable);
  return (
    uses.length > 0 && uses.every((use) => isResult(hook, use, depth + 1) || isDependency(s, use, use + 1))
  );
}

/** Whether the member of an object literal at `start` belongs to one the hook returns. */
const isInResult = (hook: Hook, start: number) => isResult(hook, hook.s.block[start] ?? -1);

/** Whether the function `[start, end)` leaves the hook under the name its callers look for: `{ mutate: save.mutate }`. */
function isReturnedAsMutate(hook: Hook, start: number, end: number): boolean {
  const { tokens } = hook.s;
  if (!isOneOf(tokens[end], [",", "}"])) return false;
  const isShorthand = isOneOf(tokens[start - 1], ["{", ","]) && end === start + 1;
  const key = isPunctuation(tokens[start - 1], ":") ? start - 2 : isShorthand ? start : -1;
  return MUTATE.has(tokens[key]?.text ?? "") && isInResult(hook, start);
}

/** The `(` of every call of a mutate function in the hook; `undefined` when it goes elsewhere. */
function followFunction(hook: Hook, declared: number): number[] | undefined {
  const calls: number[] = [];
  if (hook.isLost((hook.s.tokens[declared] as Token).text)) return undefined;
  for (const use of findUses(hook, declared)) {
    if (isPunctuation(hook.s.tokens[use + 1], "(")) calls.push(use + 1);
    else if (!isReturnedAsMutate(hook, use, use + 1) && !isDependency(hook.s, use, use + 1)) return undefined;
  }
  return calls;
}

/** The same for the variable that holds the mutation itself, or what is left of it. */
function followMutation(hook: Hook, declared: number): number[] | undefined {
  const { s } = hook;
  const { tokens } = s;
  const calls: number[] = [];
  if (hook.isLost((tokens[declared] as Token).text)) return undefined;
  for (const use of findUses(hook, declared)) {
    if (isOneOf(tokens[use + 1], [".", "?."])) {
      if (!MUTATE.has(tokens[use + 2]?.text ?? "")) continue;
      if (isPunctuation(tokens[use + 3], "(")) calls.push(use + 3);
      else if (!isReturnedAsMutate(hook, use, use + 3) && !isDependency(s, use, use + 3)) return undefined;
      continue;
    }
    const isPassedOn = isSpread(s, use)
      ? isOneOf(tokens[use + 1], [",", "}"]) && isInResult(hook, use)
      : isResult(hook, use) && !isPunctuation(tokens[use + 1], "[");
    if (!isPassedOn && !isDependency(s, use, use + 1)) return undefined;
  }
  return calls;
}

/** The `(` of the call that takes the options with a member at `member`: `useMutation({ mutationFn })`. */
function findMutationCall(hook: Hook, member: number): number | undefined {
  const { s } = hook;
  const { tokens, block, paren } = s;
  let open = block[member] ?? -1;
  for (let step = 0; step < 4 && open > hook.node.open; step++) {
    const before = tokens[open - 1];
    if (isPunctuation(before, ":")) {
      open = block[open] ?? -1;
      continue;
    }
    if (isOneOf(before, ["(", ","])) return paren[open];
    const variable = findVariable(s, open);
    const uses = variable < 0 ? [] : findUses(hook, variable);
    const [use] = uses;
    if (use === undefined || uses.length > 1) return undefined;
    if (!isSpread(s, use)) {
      const isArgument = isOneOf(tokens[use - 1], ["(", ","]) && isOneOf(tokens[use + 1], [")", ","]);
      return isArgument ? paren[use] : undefined;
    }
    open = block[use] ?? -1;
  }
  return undefined;
}

/** The index where the callee of the call at `open` starts: `query` of `query.useMutation<A>(`. */
function findCalleeStart({ tokens }: Scan, open: number): number {
  let start = open - 1;
  if (countClosedAngles(tokens[start]) > 0) start = skipGenericBackwards(tokens, start) - 1;
  if (!isWord(tokens[start])) return -1;
  while (isPunctuation(tokens[start - 1], ".") && isWord(tokens[start - 2])) start -= 2;
  return start;
}

/**
 * The `(` of every call that the hook itself makes of the mutation whose `mutationFn` is named at `member`
 * (`const saveDraft = () => mutation.mutate(draft)`). `undefined` when the hook does anything with the mutation that
 * may send a body from a place nobody looks at: it passes the mutation on, or returns `mutate` under another name.
 */
export function findOwnMutateCalls(hook: Hook, member: number): number[] | undefined {
  const { s, node, findFunctions } = hook;
  const { tokens, match } = s;
  const call = findMutationCall(hook, member) ?? -1;
  const start = call < 0 ? -1 : findCalleeStart(s, call);
  const close = match[call] ?? -1;
  if (start < 0 || close < 0 || isOneOf(tokens[close + 1], [".", "?.", "[", "(", "!"])) return undefined;
  if (findFunctions(start)[0]?.open !== node.open) return undefined;
  const pattern = isPunctuation(tokens[start - 1], "=") ? start - 2 : -1;
  if (!isPunctuation(tokens[pattern], "}")) {
    if (isWord(tokens[start - 1], "return") || isPunctuation(tokens[start - 1], "=>")) return [];
    const variable = findVariable(s, start);
    return variable < 0 ? undefined : followMutation(hook, variable);
  }
  const open = match[pattern] ?? -1;
  if (open < 0 || !DECLARE.has(tokens[open - 1]?.text ?? "")) return undefined;
  const calls: number[] = [];
  for (let from = open + 1; from < pattern; ) {
    const end = findListEnd(s, from, pattern);
    const isRest = isPunctuation(tokens[from], ".");
    const isMutate = MUTATE.has(tokens[from]?.text ?? "");
    if (isRest || isMutate) {
      if (!isWord(tokens[end - 1])) return undefined;
      const found = isRest ? followMutation(hook, end - 1) : followFunction(hook, end - 1);
      if (found === undefined) return undefined;
      calls.push(...found);
    }
    from = end + 1;
  }
  return calls;
}
