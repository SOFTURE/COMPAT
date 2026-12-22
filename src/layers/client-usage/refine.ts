import type { Evidence, Finding } from "../../model/finding.js";
import { err, ok, type Result } from "../../result.js";
import type { FindingRevision } from "../layer.js";
import { OPENAPI_LAYER } from "../openapi/classify.js";
import { CLIENT_USAGE_LAYER } from "./config.js";
import { DEFAULT_EXPORT, type ObjectMember } from "./declarations.js";
import {
  findSentLiterals,
  type SentSite,
  type SentStop,
  type SourceFile,
  scanSources,
} from "./find-sent-literals.js";
import { type ClientPackages, createNameResolver, type NameResolver } from "./module-names.js";
import { findModuleLoads, findObjectUses, type ObjectName } from "./object-uses.js";
import { fillsParameter, isSamePath, parseOperation } from "./paths.js";
import {
  ANY_CALLER,
  type ClientModel,
  type ClientOperation,
  readDeclaredNames,
  type TypeMember,
} from "./read-typescript-client.js";
import type { RequestBody } from "./request-body.js";
import { findTextCalls } from "./text-names.js";

/** oasdiff checks a client that always sends the property makes harmless, by what "always sends" must mean. */
const PROPERTY_RULES: Record<string, "required" | "not-nullable"> = {
  "request-property-became-required": "required",
  "new-required-request-property": "required",
  "request-property-became-not-nullable": "not-nullable",
};

const MAX_EVIDENCE = 10;

/** A file whose exports the generated client passes on; without operations it may request any. */
export type PassedOnFile = { path: string; operations?: ClientOperation[] };

/** What one client ref calls, read from its generated client. */
export type ClientRefUsage = {
  client: string;
  api: string;
  ref: string;
  commit: string;
  /** Repository-relative path of the generated client at this ref. */
  clientPath: string;
  model: ClientModel;
  /** Files whose requests the client's code may reach through the generated client, although nothing reads who does. */
  passedOn?: PassedOnFile[];
  /** Identifiers in the client's own sources; `undefined` when no sources are configured. */
  sourceIdentifiers?: Set<string>;
  /** Members the client's own sources read by name, as `readMemberUses` writes them. */
  memberUses?: Set<string>;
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

/** `passedOnFrom` names the file of `ClientRefUsage.passedOn` that may make the request, which proves nothing about it. */
type CalledOperation = ClientOperation & { passedOnFrom?: string };

export type Call = { usage: ClientRefUsage; operations: CalledOperation[] };

/**
 * Whether the ref's own code calls the operation; without sources every client operation counts, and so does one
 * whose function has no name that every caller has to write. A function the generated client names itself (a hook or a
 * wrapper around the call) counts too: the ref's code calls the wrapper, never the function, so its absence from the
 * sources proves nothing. A function that only returns the path counts where the ref's code names it, which may then
 * send any request to it.
 */
export function isCalled(usage: ClientRefUsage, operation: ClientOperation): boolean {
  const { sourceIdentifiers, model } = usage;
  const { functionName, member, isPathOnly } = operation;
  if (sourceIdentifiers === undefined) return isPathOnly !== true;
  if (functionName === undefined || sourceIdentifiers.has(functionName)) return true;
  if (!isPathOnly && model.referencedFunctions.has(functionName)) return true;
  if (getTextCalls(usage).has(functionName)) return true;
  if (model.namedObjects.get(functionName)?.some((names) => isHandedOn(usage, names))) return true;
  return member !== undefined && mayGetWholeObject(usage, operation, member);
}

const resolvers = new WeakMap<ClientRefUsage, NameResolver>();

function getNameResolver(usage: ClientRefUsage): NameResolver {
  let names = resolvers.get(usage);
  if (names === undefined) {
    const { model, clientPath, packages } = usage;
    const functions = model.operations.flatMap(({ functionName }) => functionName ?? []);
    const objects = model.operations.flatMap(({ member }) => member?.containers.at(-1) ?? []);
    names = createNameResolver({
      files: scanSources(usage.sources ?? []).map(({ path, s }) => ({
        path,
        s,
        declared: readDeclaredNames(s),
        typeParameters: new Set(),
      })),
      client: { path: clientPath, declared: new Set([...functions, ...objects, ...model.types.keys()]) },
      packages,
    });
    resolvers.set(usage, names);
  }
  return names;
}

const textCalls = new WeakMap<ClientRefUsage, Map<string, SentSite>>();

/** The client functions the ref's own code may call by a name in a string, each with the first place that holds it. */
function getTextCalls(usage: ClientRefUsage): Map<string, SentSite> {
  let found = textCalls.get(usage);
  if (found === undefined) {
    const { model, clientPath: target } = usage;
    found = findTextCalls({
      files: scanSources(usage.sources ?? []),
      names: getNameResolver(usage),
      target,
      functions: new Set(model.operations.flatMap(({ functionName }) => functionName ?? [])),
      objects: new Set(model.operations.flatMap(({ member }) => member?.containers.at(-1) ?? [])),
      types: new Set(model.types.keys()),
    });
    textCalls.set(usage, found);
  }
  return found;
}

type ObjectSearch = {
  files: Parameters<typeof findObjectUses>[0];
  /** The names that give the default export of the client, or the client as a whole; `file` as in `ObjectName`. */
  modules: { name: string; origin: "default" | "*"; file?: string }[];
  /** By the names that lead to an object of the client, whether the ref's own code hands it on. */
  handedOn: Map<ObjectName[], boolean>;
};

const objectSearches = new WeakMap<ClientRefUsage, ObjectSearch>();

/** What every search for an object of the client needs from the ref's own code, read once. */
function getObjectSearch(usage: ClientRefUsage): ObjectSearch {
  let search = objectSearches.get(usage);
  if (search === undefined) {
    const { clientPath } = usage;
    const files = scanSources(usage.sources ?? []);
    const resolver = getNameResolver(usage);
    search = {
      files: files.map(({ path, s, holes, unread }) => {
        const scans = [s, ...holes];
        const loads = scans
          .flatMap(findModuleLoads)
          .filter(({ specifier }) => resolver.mayLeadTo(path, specifier, clientPath));
        return { path, scans, unread, loads };
      }),
      modules: files.flatMap(({ path }) =>
        resolver
          .listModuleNames(path, clientPath)
          .map(({ name, origin, isPassedOn }) => ({ name, origin, ...(isPassedOn ? {} : { file: path }) })),
      ),
      handedOn: new Map(),
    };
    objectSearches.set(usage, search);
  }
  return search;
}

/** Whether the ref's own code does more with an object of the client than read its members by their names. */
function isHandedOn(usage: ClientRefUsage, names: ObjectName[]): boolean {
  const { files, modules, handedOn } = getObjectSearch(usage);
  let result = handedOn.get(names);
  if (result === undefined) {
    result = names.some((item) => {
      const isDefault = item.name === DEFAULT_EXPORT;
      const modulePath = [isDefault ? "default" : item.name, ...item.path];
      const start: ObjectName[] = modules
        .filter(({ origin }) => isDefault || origin === "*")
        .map(({ origin, ...module }) => ({ ...module, path: origin === "*" ? modulePath : item.path }));
      if (!isDefault) start.push(item);
      return findObjectUses(files, start, { isClient: false, modulePath }).isHandedOn;
    });
    handedOn.set(names, result);
  }
  return result;
}

/**
 * Whether code that gets the object around the operation's function may call it by a name of its own, as a query
 * library calls `queryFn` of `petQueries.list`. Not when a name on the way to the object is never used, and not when
 * the sources read another client function of the same object by its name, as they do with a client.
 */
function mayGetWholeObject(usage: ClientRefUsage, operation: ClientOperation, member: ObjectMember): boolean {
  const { sourceIdentifiers, memberUses, model } = usage;
  const isUsed = (name: string) => sourceIdentifiers?.has(name) || model.referencedObjects.has(name);
  if (!member.containers.every(isUsed)) return false;
  const [container] = member.containers;
  return !model.operations.some(
    ({ functionName, member: other }) =>
      other?.object === member.object &&
      functionName !== operation.functionName &&
      (memberUses?.has(`${container}.${functionName}`) || memberUses?.has(`.${functionName}`)),
  );
}

/**
 * The operations of the ref that may call the one of the spec. A client that never writes the path with its parameter
 * may write a value there (`/settings/theme`); one that does, as a generated client does, means another path by it.
 */
export function findCalls(usage: ClientRefUsage, method: string, path: string): CalledOperation[] {
  const called = findOperations(usage.model.operations, method, path).filter((item) => isCalled(usage, item));
  const passedOn = (usage.passedOn ?? []).flatMap(({ path: passedOnFrom, operations }) =>
    operations === undefined
      ? [{ method: "*" as const, path, line: 0, passedOnFrom }]
      : findOperations(operations, method, path).map(({ body: _, ...item }) => ({ ...item, passedOnFrom })),
  );
  return [...called, ...passedOn];
}

function findOperations(
  operations: readonly ClientOperation[],
  method: string,
  path: string,
): ClientOperation[] {
  const isOfMethod = (operation: ClientOperation) => operation.method === "*" || operation.method === method;
  const isOfPath = (operation: ClientOperation) => isSamePath(operation.pathPattern ?? operation.path, path);
  // A path that is only possible says nothing about how the client writes the others.
  const isWritten = operations.some(
    (operation) => !operation.isPossible && isOfMethod(operation) && isOfPath(operation),
  );
  return operations.filter(
    (operation) =>
      isOfMethod(operation) && (isOfPath(operation) || (!isWritten && fillsParameter(operation.path, path))),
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

/** Where the call is made; the client itself for a file that is not there. */
export function toCallEvidence(usage: ClientRefUsage, { line, passedOnFrom }: CalledOperation): Evidence {
  if (line === 0) return toEvidence(usage);
  return { ...toEvidence(usage, line), ...(passedOnFrom === undefined ? {} : { path: passedOnFrom }) };
}

/** Names the files that may make the calls, since nothing reads what the client's code does with them. */
export function describePassedOn(calls: readonly Call[]): string {
  const files = new Set(
    calls.flatMap(({ operations }) => operations.flatMap(({ passedOnFrom }) => passedOnFrom ?? [])),
  );
  return files.size === 0
    ? ""
    : `; the client passes on ${[...files].join(", ")}, which may request it and is not read`;
}

/**
 * The property path an oasdiff message quotes: `the request property \`a/b\` became required` → ["a", "b"].
 * `undefined` without one, or when a back-quote in the name leaves open where the path ends.
 */
export function readPropertyPath(message: string): string[] | undefined {
  const [, path, ...rest] = message.split("`");
  return path && rest.length === 1 ? splitPropertyPath(path) : undefined;
}

/** The segments between the slashes; the one in `allOf[#/components/schemas/Pet]` separates nothing. */
function splitPropertyPath(path: string): string[] {
  const segments = [""];
  let depth = 0;
  for (const char of path) {
    if (char === "[") depth++;
    if (char === "]") depth = Math.max(0, depth - 1);
    if (char === "/" && depth === 0) segments.push("");
    else segments[segments.length - 1] += char;
  }
  return segments;
}

/**
 * Segments that stand for a keyword of the schema, not for a property: `additionalProperties` for the values of a map,
 * `/not`, `/then`, `p/contains` ... of OpenAPI 3.1, and `oneOf[...]`, `prefixItems[...]`, `/patternProperties[...]`.
 * An empty one stands in front of a keyword at the top and behind the items of an array (`p/items/`).
 */
const SCHEMA_KEYWORD =
  /^(?:|additionalProperties|not|if|then|else|contains|propertyNames|unevaluatedItems|unevaluatedProperties|.*\[.*\])$/;

/**
 * The property path as steps through the client types: `allOf[...]` segments are dropped, since every part of an
 * allOf describes the same value, which a generated client writes as one type or an intersection.
 */
const toSteps = (propertyPath: string[]) => propertyPath.filter((segment) => !/^allOf\[.*\]$/.test(segment));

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
  const { body } = operation;
  if (body === undefined || body.mayBeWrapped) return err(undefined);
  const memberPath = toSteps(propertyPath);
  const member = findDeclaredAlwaysSent(usage.model, body, memberPath, rule);
  if (member !== undefined) return ok({ by: "type", member });
  if (usage.sources === undefined || operation.functionName === undefined) return err(undefined);
  // The call sites are read for object literals only, whose members are properties.
  if (body.containers !== undefined || memberPath.some((segment) => SCHEMA_KEYWORD.test(segment)))
    return err(undefined);
  const wrapper = findUsedWrapper(usage, operation.functionName);
  if (wrapper !== undefined) return err({ reason: `${operation.functionName} is also called by ${wrapper}` });
  const named = getTextCalls(usage).get(operation.functionName);
  if (named !== undefined) {
    const reason = `${operation.functionName} is used without a call at ${named.path}:${named.line}`;
    return err({ reason, site: named });
  }
  const sites = findSentLiterals({
    sources: usage.sources,
    functionName: operation.functionName,
    bodyIndex: body.index,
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

/**
 * The declaration of the property if the body type always sends it under `rule`, else `undefined`. Every step must be
 * one the types make: `items` out of an array, `additionalProperties` out of a map, and a property out of an object.
 * What is left over, on either side, is no proof.
 */
function findDeclaredAlwaysSent(
  model: ClientModel,
  body: RequestBody,
  steps: string[],
  rule: "required" | "not-nullable",
): TypeMember | undefined {
  if (body.isOptional) return undefined;
  let typeName: string | undefined = body.typeName;
  let containers = body.containers ?? [];
  let member: TypeMember | undefined;
  for (const step of steps) {
    const [container, ...inner] = containers;
    if (container !== undefined) {
      if (step !== container) return undefined;
      containers = inner;
      member = undefined;
      continue;
    }
    // A type of that name may also be declared elsewhere, and then its members prove nothing.
    if (SCHEMA_KEYWORD.test(step) || typeName === undefined || !model.typeValues.has(typeName))
      return undefined;
    const members = model.types.get(typeName);
    // A `/` in the name of a property looks like a step of its own.
    if (members === undefined || [...members.keys()].some((name) => name.includes("/"))) return undefined;
    member = members.get(step);
    if (member === undefined) return undefined;
    typeName = member.typeName;
    containers = member.containers ?? [];
  }
  return member !== undefined && isAlwaysSent(model, member, rule) ? member : undefined;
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
      message: `${finding.message}; ${omitters} may send it without \`${property}\`${rule === "not-nullable" ? " or with null" : ""} (client-usage${attempt === undefined ? "" : `: ${attempt.stop.reason}`})${describePassedOn(omitting.map(({ call }) => call))}${describeStaleBundle(omitting.map(({ call }) => call))}`,
      evidence: capEvidence(finding, [
        ...(stoppedAt === undefined ? [] : [stoppedAt]),
        ...omitting.flatMap(({ call }) => call.operations.map((item) => toCallEvidence(call.usage, item))),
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

  const isRead = calls.some(({ operations }) => operations.some((item) => item.passedOnFrom === undefined));
  return {
    ...finding,
    message: `${finding.message}; ${isRead ? "called" : "may be called"} by ${formatRefs(calls.map((call) => call.usage))} (client-usage)${describePassedOn(calls)}${describeStaleBundle(calls)}`,
    evidence: capEvidence(
      finding,
      calls.flatMap((call) => call.operations.map((item) => toCallEvidence(call.usage, item))),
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
