import { globToRegExp, matchesGlob } from "../../git/glob.js";
import type { Finding, LayerResult } from "../../model/finding.js";
import { fillConstantHoles, getPossiblePaths, isSamePath, parseOperation } from "../client-usage/paths.js";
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

/** Whether a glob segment names anything, so a client path matched by it alone is not matched by chance. */
const hasLiteral = (segment: string) => /[^*?]/.test(segment);

/**
 * Whether a client path matches the path glob of a `returnedBy` operation. A path parameter of the glob matches
 * the `{}` of the normalized client path, and a client that prefixes its paths differently from the spec
 * (`/pets` against `/api/pets`) still matches, as `isSamePath` allows for `openapi` findings: a miss here
 * would read as "does not call" and turn the finding safe.
 */
function matchesPath(callPath: string, glob: string): boolean {
  const pattern = glob.replace(PATH_PARAMETER, "*");
  // Client paths are lower-cased, and ASP.NET routes ignore case.
  const test = (prefix: string, path: string) =>
    new RegExp(`^${prefix}${globToRegExp(path).source.slice(1)}`, "i").test(callPath);
  if (test("(?:/[^/]+)*", pattern)) return true;
  // Segments cannot be dropped from a glob whose alternation spans them.
  if (pattern.includes("{")) return false;
  const segments = pattern.split("/").filter((segment) => segment !== "");
  for (let skipped = 1; skipped < segments.length; skipped++) {
    const rest = segments.slice(skipped);
    // The client may lack a prefix the spec writes out; a rest that starts with a parameter matches by chance.
    if (!hasLiteral(segments[skipped - 1] as string) || !hasLiteral(rest[0] as string)) break;
    if (test("", `/${rest.join("/")}`)) return true;
  }
  return false;
}

/** Whether a called operation matches `METHOD /path/glob`; a call with an unknown method matches every method. */
function matchesOperation(call: Operation, glob: string): boolean {
  const [method, path] = glob.split(" ") as [string, string];
  const isMethod = method === "*" || call.method === "*" || call.method === method.toLowerCase();
  if (!isMethod) return false;
  return getPossiblePaths(call.pathPattern ?? call.path)
    .flatMap((callPath) => fillConstantHoles(callPath, path))
    .some((callPath) => matchesPath(callPath, path));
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
          if (!entry.operations.some((glob) => matchesOperation(call, glob))) continue;
          // An added operation the entry does not name says nothing about the ones that return the code.
          const isNew = (added.get(entry.api) ?? []).some(
            (operation) =>
              operation.method === call.method &&
              isSamePath(call.path, operation.path) &&
              entry.operations.some((glob) => matchesOperation(operation, glob)),
          );
          if (isNew) {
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
