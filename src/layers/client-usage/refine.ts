import type { Evidence, Finding } from "../../model/finding.js";
import { err, ok, type Result } from "../../result.js";
import type { FindingRevision } from "../layer.js";
import { OPENAPI_LAYER } from "../openapi/classify.js";
import { CLIENT_USAGE_LAYER } from "./config.js";
import { findSentLiterals, type SentSite, type SentStop, type SourceFile } from "./find-sent-literals.js";
import type { ClientPackages } from "./module-names.js";
import { isSamePath, parseOperation } from "./paths.js";
import {
  ANY_CALLER,
  type ClientModel,
  type ClientOperation,
  type TypeMember,
} from "./read-typescript-client.js";

/** oasdiff checks a client that always sends the property makes harmless, by what "always sends" must mean. */
const PROPERTY_RULES: Record<string, "required" | "not-nullable"> = {
  "request-property-became-required": "required",
  "new-required-request-property": "required",
  "request-property-became-not-nullable": "not-nullable",
};

const MAX_EVIDENCE = 10;

/** What one client ref calls, read from its generated client. */
export type ClientRefUsage = {
  client: string;
  api: string;
  ref: string;
  commit: string;
  /** Repository-relative path of the generated client at this ref. */
  clientPath: string;
  model: ClientModel;
  /** Identifiers in the client's own sources; `undefined` when no sources are configured. */
  sourceIdentifiers?: Set<string>;
  /** The client's own sources; `undefined` when none are configured. */
  sources?: SourceFile[];
  /** The packages this ref installs and declares; `undefined` when its manifests do not tell. */
  packages?: ClientPackages | undefined;
  /** Branch sites in the client's own sources per enum branch target key; `undefined` without sources. */
  branches?: Map<string, { path: string; line: number }[]>;
  /** Set for a client deployed with the server: this ref only runs in tabs opened before the deploy. */
  deployedWith?: "revision";
};

export type RefineSummary = { revisions: FindingRevision[]; toSafe: number; withEvidence: number };

export type Call = { usage: ClientRefUsage; operations: ClientOperation[] };

/**
 * Whether the ref's own code calls the operation; without sources every client operation counts. A function
 * the generated client names itself (a hook or a wrapper around the call) counts too: the ref's code calls the
 * wrapper, never the function, so its absence from the sources proves nothing. A function that only returns the path
 * counts where the ref's code names it, which may then send any request to it.
 */
export function isCalled(usage: ClientRefUsage, operation: ClientOperation): boolean {
  if (operation.isPathOnly) return usage.sourceIdentifiers?.has(operation.functionName ?? "") === true;
  if (usage.sourceIdentifiers === undefined || operation.functionName === undefined) return true;
  return (
    usage.sourceIdentifiers.has(operation.functionName) ||
    usage.model.referencedFunctions.has(operation.functionName)
  );
}

export function findCalls(usage: ClientRefUsage, method: string, path: string): ClientOperation[] {
  return usage.model.operations.filter(
    (operation) =>
      (operation.method === "*" || operation.method === method) &&
      isSamePath(operation.pathPattern ?? operation.path, path) &&
      isCalled(usage, operation),
  );
}

/** `mobile@2.0.1, 2.1.1; admin@1.0.0`: refs grouped by client in the order given. */
export function formatRefs(usages: readonly { client: string; ref: string }[]): string {
  const byClient = new Map<string, string[]>();
  for (const usage of usages) byClient.set(usage.client, [...(byClient.get(usage.client) ?? []), usage.ref]);
  return [...byClient].map(([client, refs]) => `${client}@${refs.join(", ")}`).join("; ");
}

export function toEvidence(usage: ClientRefUsage, line?: number): Evidence {
  const evidence: Evidence = { side: "client", ref: usage.ref, commit: usage.commit, path: usage.clientPath };
  if (line !== undefined) evidence.line = line;
  return evidence;
}

/** The first back-quoted name in an oasdiff message: `the request property \`a/b\` became required` → ["a", "b"]. */
export function readPropertyPath(message: string): string[] | undefined {
  const match = /`([^`]+)`/.exec(message);
  if (!match) return undefined;
  const segments = (match[1] as string).split("/").filter((segment) => segment !== "");
  return segments.length > 0 ? segments : undefined;
}

/**
 * The property path as members of the client types: `allOf[...]` segments are dropped, since a
 * generated client flattens allOf into one type or an intersection. `undefined` under `oneOf[...]`
 * or `anyOf[...]`, where no single client type proves the property is always sent.
 */
function toMemberPath(propertyPath: string[]): string[] | undefined {
  if (propertyPath.some((segment) => /^(oneOf|anyOf)\[/.test(segment))) return undefined;
  return propertyPath.filter((segment) => !segment.startsWith("allOf["));
}

/** Where the client proves it always sends the property: the type declaration, or the call sites' literals. */
type SentProof = { by: "type"; member: TypeMember } | { by: "call-sites"; sites: SentSite[] };

/**
 * How the call always sends the property under `rule`. The generated type mirrors the base contract,
 * which allowed the omission, so when it does not prove it the call sites' literals may. The error is
 * where the call-site reader stopped, `undefined` when it did not run.
 */
export function findAlwaysSent(
  usage: ClientRefUsage,
  operation: ClientOperation,
  propertyPath: string[],
  rule: "required" | "not-nullable",
): Result<SentProof, SentStop | undefined> {
  const memberPath = toMemberPath(propertyPath);
  if (memberPath === undefined || operation.body === undefined || operation.body.mayBeWrapped)
    return err(undefined);
  const member = findDeclaredAlwaysSent(usage.model, operation, memberPath, rule);
  if (member !== undefined) return ok({ by: "type", member });
  if (usage.sources === undefined || operation.functionName === undefined) return err(undefined);
  const wrapper = findUsedWrapper(usage, operation.functionName);
  if (wrapper !== undefined) return err({ reason: `${operation.functionName} is also called by ${wrapper}` });
  const sites = findSentLiterals({
    sources: usage.sources,
    functionName: operation.functionName,
    bodyIndex: operation.body.index,
    memberPath,
    clientTypes: usage.model.types,
    clientLiteralTypes: usage.model.literalTypes,
    clientPath: usage.clientPath,
    packages: usage.packages,
  });
  return sites.ok ? ok({ by: "call-sites", sites: sites.value }) : sites;
}

/**
 * A function of the generated client that calls `functionName` and that the ref's own code uses, such as the hook
 * `useCreatePet` around `createPet`: the bodies it sends are not at the call sites of `functionName`.
 */
function findUsedWrapper(usage: ClientRefUsage, functionName: string): string | undefined {
  for (const wrapper of usage.model.wrappers.get(functionName) ?? []) {
    if (wrapper === ANY_CALLER) return "other code of the generated client";
    if (usage.sourceIdentifiers === undefined || usage.sourceIdentifiers.has(wrapper)) {
      return `${wrapper} of the generated client`;
    }
  }
  return undefined;
}

/** The declaration of the property if the body type always sends it under `rule`, else `undefined`. */
function findDeclaredAlwaysSent(
  model: ClientModel,
  operation: ClientOperation,
  memberPath: string[],
  rule: "required" | "not-nullable",
): TypeMember | undefined {
  if (operation.body === undefined || operation.body.isOptional) return undefined;
  let typeName: string | undefined = operation.body.typeName;
  let member: TypeMember | undefined;
  for (const segment of memberPath) {
    // A type of that name may also be declared elsewhere, and then its members prove nothing.
    if (typeName === undefined || !model.typeValues.has(typeName)) return undefined;
    member = model.types.get(typeName)?.get(segment);
    if (member === undefined) return undefined;
    typeName = member.typeName;
  }
  if (member === undefined) return undefined;
  return isAlwaysSent(model, member, rule) ? member : undefined;
}

/** Whether the declared type leaves no room for an omitted value or, for `not-nullable`, for `null`. */
function isAlwaysSent(model: ClientModel, member: TypeMember, rule: "required" | "not-nullable"): boolean {
  // An omitted property can reach the server as null, so the not-nullable rule needs it always sent too.
  if (member.isOptional) return false;
  if (rule === "not-nullable" && member.isNullable) return false;
  // `null` or `undefined` may come in through a name: an alias, or a type nobody read.
  return member.valueTypes.every((name) => {
    const value = model.typeValues.get(name);
    return value !== undefined && !value.isUndefinable && (rule === "required" || !value.isNullable);
  });
}

function toProofEvidence(usage: ClientRefUsage, proof: SentProof): Evidence[] {
  if (proof.by === "type") return [toEvidence(usage, proof.member.line)];
  return proof.sites.map((site) => ({ ...toEvidence(usage, site.line), path: site.path }));
}

export function capEvidence(finding: Finding, added: Evidence[]): Evidence[] {
  return [...finding.evidence, ...added.slice(0, MAX_EVIDENCE)];
}

/** `; stale bundle only` when every calling ref belongs to a client deployed with the server. */
function describeStaleBundle(calls: readonly Call[]): string {
  return calls.every((call) => call.usage.deployedWith === "revision")
    ? "; stale bundle only: the client deploys with the server, so only tabs opened before the deploy run these builds"
    : "";
}

/** The first place the call-site reader stopped for a ref that may omit the property. */
export function findFirstStop(
  omitting: readonly { call: Call; proofs: Result<SentProof, SentStop | undefined>[] }[],
): { usage: ClientRefUsage; stop: SentStop } | undefined {
  for (const { call, proofs } of omitting) {
    for (const proof of proofs) {
      if (!proof.ok && proof.error !== undefined) return { usage: call.usage, stop: proof.error };
    }
  }
  return undefined;
}

function refineFinding(finding: Finding, usages: readonly ClientRefUsage[]): Finding | undefined {
  const operation = parseOperation(finding.subject);
  if (operation === undefined) return undefined;
  const calls: Call[] = usages
    .map((usage) => ({ usage, operations: findCalls(usage, operation.method, operation.path) }))
    .filter((call) => call.operations.length > 0);

  if (calls.length === 0) {
    return {
      ...finding,
      class: "safe",
      evidence: capEvidence(
        finding,
        usages.map((usage) => toEvidence(usage)),
      ),
      reclassified: {
        from: finding.class,
        by: CLIENT_USAGE_LAYER,
        reason: `not called by ${formatRefs(usages)}`,
      },
    };
  }

  const rule = PROPERTY_RULES[finding.id];
  const propertyPath = rule === undefined ? undefined : readPropertyPath(finding.message);
  if (rule !== undefined && propertyPath !== undefined) {
    const sent = calls.map((call) => ({
      call,
      proofs: call.operations.map((item) => findAlwaysSent(call.usage, item, propertyPath, rule)),
    }));
    const omitting = sent.filter(({ proofs }) => proofs.some((proof) => !proof.ok));
    const property = propertyPath.join("/");
    if (omitting.length === 0) {
      const what = rule === "required" ? "always sent" : "always sent non-null";
      const proofs = sent.flatMap(({ call, proofs }) =>
        proofs.flatMap((proof) => (proof.ok ? [{ usage: call.usage, proof: proof.value }] : [])),
      );
      const where = proofs.some(({ proof }) => proof.by === "call-sites") ? "the call sites of " : "";
      return {
        ...finding,
        class: "safe",
        evidence: capEvidence(
          finding,
          proofs.flatMap(({ usage, proof }) => toProofEvidence(usage, proof)),
        ),
        reclassified: {
          from: finding.class,
          by: CLIENT_USAGE_LAYER,
          reason: `\`${property}\` is ${what} by ${where}${formatRefs(calls.map((call) => call.usage))}`,
        },
      };
    }
    const omitters = formatRefs(omitting.map(({ call }) => call.usage));
    const attempt = findFirstStop(omitting);
    const stoppedAt =
      attempt?.stop.site === undefined
        ? undefined
        : { ...toEvidence(attempt.usage, attempt.stop.site.line), path: attempt.stop.site.path };
    const refined: Finding = {
      ...finding,
      message: `${finding.message}; ${omitters} may send it without \`${property}\`${rule === "not-nullable" ? " or with null" : ""} (client-usage${attempt === undefined ? "" : `: ${attempt.stop.reason}`})${describeStaleBundle(omitting.map(({ call }) => call))}`,
      evidence: capEvidence(finding, [
        ...(stoppedAt === undefined ? [] : [stoppedAt]),
        ...omitting.flatMap(({ call }) => call.operations.map((item) => toEvidence(call.usage, item.line))),
      ]),
    };
    if (attempt !== undefined) {
      refined.reclassifyAttempt = {
        reason: attempt.stop.reason,
        ...(stoppedAt === undefined ? {} : { stoppedAt }),
      };
    }
    return refined;
  }

  return {
    ...finding,
    message: `${finding.message}; called by ${formatRefs(calls.map((call) => call.usage))} (client-usage)${describeStaleBundle(calls)}`,
    evidence: capEvidence(
      finding,
      calls.flatMap((call) => call.operations.map((item) => toEvidence(call.usage, item.line))),
    ),
  };
}

/**
 * Re-classifies the `openapi` findings of every API that has live clients: an operation no client
 * ref calls drops to `safe`; a request property every calling ref always sends drops to `safe`
 * for the property rules; anything still used keeps its class and gains the calls as evidence.
 * Accepted and `safe` findings are left alone.
 */
export function refineFindings(
  findings: readonly Finding[],
  usages: readonly ClientRefUsage[],
): RefineSummary {
  const summary: RefineSummary = { revisions: [], toSafe: 0, withEvidence: 0 };
  findings.forEach((finding, index) => {
    if (finding.layer !== OPENAPI_LAYER || finding.accepted || finding.class === "safe") return;
    const apiUsages = usages.filter((usage) => usage.api === finding.scope);
    if (apiUsages.length === 0) return;
    const refined = refineFinding(finding, apiUsages);
    if (refined === undefined) return;
    summary.revisions.push({ layer: OPENAPI_LAYER, index, finding: refined });
    if (refined.class === "safe") summary.toSafe++;
    else summary.withEvidence++;
  });
  return summary;
}
