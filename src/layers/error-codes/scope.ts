import { globToRegExp, matchesGlob } from "../../git/glob.js";
import type { Finding, LayerResult } from "../../model/finding.js";
import {
  ANY_PREFIX,
  fillConstantHoles,
  getPossiblePaths,
  normalizePath,
  parseOperation,
} from "../client-usage/paths.js";
import { formatRefs } from "../client-usage/refine.js";
import type { ClientRefCalls } from "../layer.js";
import { OPENAPI_LAYER } from "../openapi/classify.js";
import { ERROR_CODES_LAYER, type ReturnedBy } from "./config.js";

type Operation = { method: string; path: string; pathPattern?: string };

type ScopeErrorCodesOptions = {
  returnedBy: readonly ReturnedBy[];
  clients: readonly { name: string; usage?: string[] }[];
  /** What live client refs call; `undefined` when `client-usage` did not run. */
  calls: readonly ClientRefCalls[] | undefined;
  /** Results of the earlier layers; the `endpoint-added` findings of `openapi` mark operations new in the revision. */
  results: readonly LayerResult[] | undefined;
};

/** Operations `openapi` reports as `endpoint-added`, by API. */
function getAddedOperations(results: readonly LayerResult[] | undefined): Map<string, Operation[]> {
  const added = new Map<string, Operation[]>();
  for (const result of results ?? []) {
    if (result.layer !== OPENAPI_LAYER || result.status === "skipped") continue;
    for (const finding of result.findings) {
      const operation = finding.id === "endpoint-added" ? parseOperation(finding.subject) : undefined;
      if (operation !== undefined) added.set(finding.scope, [...(added.get(finding.scope) ?? []), operation]);
    }
  }
  return added;
}

/** A path parameter as a spec writes it (`{cartId}`) or as a client path carries it (`{}`); a glob alternation holds a comma. */
const PATH_PARAMETER = /\{[^{},/]*\}/g;
/** The innermost alternation of a glob: `{v1,v2}`. */
const ALTERNATION = /\{([^{},]*,[^{}]*)\}/;
/** How many globs an operation may stand for before its alternations stay as they are. */
const MAX_ALTERNATIVES = 64;

/** Whether a glob segment names anything, so a client path matched by it alone is not matched by chance. */
const hasLiteral = (segment: string) => /[^*?]/.test(segment);

/** The globs behind the alternations: `/v1/carts` and `/v2/carts` of `/{v1,v2}/carts`. */
function expandAlternations(glob: string): string[] {
  const done: string[] = [];
  const pending = [glob];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const found = done.length + pending.length < MAX_ALTERNATIVES ? ALTERNATION.exec(next) : null;
    if (found === null) {
      done.push(next);
      continue;
    }
    const [before, after] = [next.slice(0, found.index), next.slice(found.index + found[0].length)];
    for (const option of (found[1] as string).split(",")) pending.push(before + option + after);
  }
  return done;
}

/** The pattern of a path glob without its anchors; `/carts/**` also stands for `/carts` itself. */
function toPathSource(glob: string): string {
  const path = glob.replace(/\/+$/, "");
  const isTree = path.endsWith("/**");
  return globToRegExp(isTree ? path.slice(0, -3) : path).source.slice(1, -1) + (isTree ? "(?:/.*)?" : "");
}

/**
 * Whether a client path matches the path glob of a `returnedBy` operation. A path parameter of the glob matches
 * the `{}` of the normalized client path, and a client that prefixes its paths differently from the spec
 * (`/pets` against `/api/pets`) still matches, as `isSamePath` allows for `openapi` findings: a miss here
 * would read as "does not call" and turn the finding safe.
 */
function matchesPath(callPath: string, glob: string): boolean {
  return expandAlternations(glob.replace(PATH_PARAMETER, "*")).some((pattern) => {
    // Client paths are lower-cased, and ASP.NET routes ignore case.
    const test = (source: string) => new RegExp(`^${source}$`, "i").test(callPath);
    if (test(`(?:/[^/]+)*${toPathSource(pattern)}`)) return true;
    // Segments cannot be dropped from a glob whose alternation spans them.
    if (pattern.includes("{")) return false;
    const segments = pattern.split("/").filter((segment) => segment !== "");
    for (let skipped = 1; skipped < segments.length; skipped++) {
      // The client may lack a prefix the spec writes out; what is left has to name something.
      const [first, ...rest] = segments.slice(skipped) as [string, ...string[]];
      if (![first, ...rest].some(hasLiteral)) break;
      // Any text would match a parameter at the start by chance (`/wishlist/items`), so only a parameter does.
      if (
        first === "*"
          ? test(`/\\{\\}${toPathSource(`/${rest.join("/")}`)}`)
          : test(toPathSource(`/${[first, ...rest].join("/")}`))
      )
        return true;
    }
    return false;
  });
}

/** Whether a called operation matches `METHOD /path/glob`; a call with an unknown method matches every method. */
function matchesOperation(call: Operation, glob: string): boolean {
  const [method, path] = glob.split(" ") as [string, string];
  const isMethod = method === "*" || call.method === "*" || call.method === method.toLowerCase();
  if (!isMethod) return false;
  if (call.pathPattern?.startsWith(ANY_PREFIX)) return true;
  return getPossiblePaths(call.pathPattern ?? call.path)
    .flatMap((callPath) => fillConstantHoles(callPath, path))
    .some((callPath) => matchesPath(callPath, path));
}

/**
 * Whether the call can only mean an operation new in the revision: its own path is new, or each operation it matches
 * is written out and new. `/carts` may be `/api/v2/carts`, but next to `/v2/carts` it is the one the base has.
 */
function callsOnlyNew(call: Operation, matched: readonly string[], added: readonly Operation[]): boolean {
  const isAdded = (path: string) =>
    added.some((operation) => operation.method === call.method && operation.path === path);
  return (
    isAdded(call.path) ||
    matched.every((glob) => isAdded(normalizePath((glob.split(" ") as [string, string])[1])))
  );
}

/**
 * Re-classifies `error-code-unknown-to-client` findings by the operations that return the code: when
 * every `returnedBy` entry matching the code names operations that the client's live refs either do not
 * call or call only as endpoints new in the revision, the finding becomes `safe`. A code no entry covers,
 * an entry whose API no client targets (it may be a typo), or a client without `client-usage` calls, keeps its finding (fail closed).
 */
export function scopeErrorCodes(
  findings: Finding[],
  options: ScopeErrorCodesOptions,
): { findings: Finding[]; notes: string[] } {
  if (options.returnedBy.length === 0) return { findings, notes: [] };
  const added = getAddedOperations(options.results);
  const unscoped = new Set<string>();
  const knownApis = new Set((options.calls ?? []).map(({ api }) => api));
  const unknownApis = new Set<string>();
  let toSafe = 0;
  const scoped = findings.map((finding) => {
    if (finding.id !== "error-code-unknown-to-client" || finding.class === "safe") return finding;
    const entries = options.returnedBy.filter((entry) =>
      entry.codes.some((glob) => matchesGlob(finding.subject, glob)),
    );
    if (entries.length === 0) return finding;
    const client = options.clients.find(({ name }) => name === finding.scope);
    const names = client?.usage ?? [finding.scope];
    const refs = (options.calls ?? []).filter((calls) => names.includes(calls.client));
    if (refs.length === 0) {
      unscoped.add(finding.scope);
      return finding;
    }
    // A client that passes on a file nobody finds may call any operation.
    if (refs.some(({ api, isIncomplete }) => isIncomplete && entries.some((entry) => entry.api === api)))
      return finding;
    const unknown = entries.filter(({ api }) => !knownApis.has(api));
    if (unknown.length > 0) {
      for (const { api } of unknown) unknownApis.add(api);
      return finding;
    }
    const reached = new Set<string>();
    const callers: ClientRefCalls[] = [];
    let callsNew = false;
    for (const entry of entries) {
      for (const ref of refs.filter(({ api }) => api === entry.api)) {
        for (const call of ref.operations) {
          const matched = entry.operations.filter((glob) => matchesOperation(call, glob));
          if (matched.length === 0) continue;
          // An added operation the entry does not name says nothing about the ones that return the code.
          const named = (added.get(entry.api) ?? []).filter((operation) =>
            entry.operations.some((glob) => matchesOperation(operation, glob)),
          );
          if (callsOnlyNew(call, matched, named)) {
            callsNew = true;
            continue;
          }
          reached.add(`${call.method.toUpperCase()} ${call.path}`);
          if (!callers.includes(ref)) callers.push(ref);
        }
      }
    }
    if (reached.size > 0) {
      return {
        ...finding,
        message: `${finding.message}; returned by ${[...reached].join(", ")}, which ${formatRefs(callers)} calls`,
      };
    }
    toSafe++;
    const returners = entries.map((entry) => `${entry.operations.join(", ")} (${entry.api})`).join("; ");
    const reason = callsNew
      ? `returned only by ${returners}; ${formatRefs(refs)} calls there only endpoints new in the revision`
      : `returned only by ${returners}, which ${formatRefs(refs)} does not call`;
    return {
      ...finding,
      class: "safe" as const,
      reclassified: { from: finding.class, by: ERROR_CODES_LAYER, reason },
    };
  });
  const notes = [...unscoped].map(
    (name) =>
      `client "${name}": no client-usage calls, so returnedBy cannot scope its codes; enable client-usage with a client named "${name}" or list its clients in clients[].usage`,
  );
  for (const api of unknownApis) {
    notes.push(
      `returnedBy names api "${api}", which no client-usage client targets, so it cannot say who calls it; its codes keep their findings`,
    );
  }
  notes.push(`returnedBy made ${toSafe} error-code-unknown-to-client finding(s) safe`);
  return { findings: scoped, notes };
}
