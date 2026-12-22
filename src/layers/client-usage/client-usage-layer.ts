import { openRefTree, type RefTree } from "../../git/ref-tree.js";
import type { Finding, LayerResult } from "../../model/finding.js";
import { formatResolvers, resolveRefList } from "../../resolve/ref-list.js";
import { err, ok, type Result } from "../../result.js";
import { defineLayer, type FindingRevision, type LayerContext } from "../layer.js";
import { OPENAPI_LAYER } from "../openapi/classify.js";
import { PERSISTED_ENUMS_LAYER } from "../persisted-enums/persisted-enums-layer.js";
import {
  CLIENT_USAGE_LAYER,
  type ClientConfig,
  type ClientUsageConfig,
  clientUsageConfigSchema,
} from "./config.js";
import { type BranchTarget, findEnumBranches } from "./find-enum-branches.js";
import type { SourceFile } from "./find-sent-literals.js";
import { createModuleFinder, readClientPackages, readPassedOnModules } from "./module-names.js";
import {
  readIdentifiers,
  readMemberUses,
  readPassedOnFile,
  readTypescriptClient,
  scanSource,
} from "./read-typescript-client.js";
import { type ClientRefUsage, formatRefs, isCalled, type PassedOnFile, refineFindings } from "./refine.js";
import { findExposedFindings, getBranchKey, refineExposedFindings, toBranchTarget } from "./refine-enums.js";
import { isRollbackCandidate, refineRollbackFindings } from "./refine-rollback.js";

type ClientOutcome = { usages: ClientRefUsage[]; notes: string[] };

export const clientUsageLayer = defineLayer({
  name: CLIENT_USAGE_LAYER,
  description:
    "Live clients: openapi and exposed enum findings re-classified by what live client refs call and branch on",
  configSchema: clientUsageConfigSchema,
  async run(context) {
    const openapi = context.results?.find((result) => result.layer === OPENAPI_LAYER);
    const enums = context.results?.find((result) => result.layer === PERSISTED_ENUMS_LAYER);
    if (openapi === undefined && enums === undefined) {
      return failed(
        `${CLIENT_USAGE_LAYER} refines openapi and exposed persisted-enums findings; enable layers.openapi or layers.persisted-enums`,
      );
    }
    const openapiFindings =
      openapi !== undefined && openapi.status !== "skipped" ? openapi.findings : undefined;
    const enumFindings = enums !== undefined && enums.status !== "skipped" ? enums.findings : [];
    const exposed = findExposedFindings(enumFindings);
    if (openapiFindings === undefined && exposed.length === 0) {
      const reason =
        openapi?.status === "skipped"
          ? `the openapi layer was skipped (${openapi.reason})`
          : "neither openapi findings nor exposed persisted-enums findings to refine";
      return { layer: CLIENT_USAGE_LAYER, status: "skipped", reason };
    }
    const usages: ClientRefUsage[] = [];
    const notes: string[] = [];
    const errors: string[] = [];
    for (const client of context.config.clients) {
      const targets = getBranchTargets(exposed, client.api);
      if (targets.length > 0 && client.sources === undefined) {
        notes.push(
          `client "${client.name}": no "sources", so whether it branches on exposed enums cannot be checked`,
        );
      }
      const outcome = await readClient(context, client, targets);
      if (!outcome.ok) {
        errors.push(`client "${client.name}": ${outcome.error}`);
        continue;
      }
      usages.push(...outcome.value.usages);
      notes.push(...outcome.value.notes);
    }
    const rollbackUsages: ClientRefUsage[] = [];
    for (const client of getRollbackClients(context.config.clients, openapiFindings ?? [])) {
      const read = await readClientRef(context.revision, client, {
        targets: [],
        clientPaths: listClientPaths(context.config.clients),
      });
      if (!read.ok) {
        errors.push(`client "${client.name}" at revision ${context.revision.ref}: ${read.error}`);
        continue;
      }
      rollbackUsages.push(read.value.usage);
      notes.push(...read.value.notes);
    }
    // A partial view of the clients could call an operation unused when it is not, so nothing is refined.
    if (errors.length > 0) return failed(errors.join("; "), notes);

    const revisions: FindingRevision[] = [];
    if (openapiFindings === undefined) {
      if (openapi?.status === "skipped") notes.push(`the openapi layer was skipped (${openapi.reason})`);
    } else {
      const apis = new Set([
        ...openapiFindings.map((finding) => finding.scope),
        ...exposed.flatMap(({ finding }) => (finding.exposure ?? []).map((exposure) => exposure.api)),
      ]);
      for (const client of context.config.clients) {
        if (!apis.has(client.api))
          notes.push(`client "${client.name}": the openapi layer has no finding for API "${client.api}"`);
      }
      const summary = refineFindings(openapiFindings, usages);
      revisions.push(...summary.revisions);
      notes.push(
        `reclassified ${summary.toSafe} openapi finding(s) to safe; ${summary.withEvidence} keep their class with client evidence`,
      );
      if (rollbackUsages.length > 0) {
        const rollback = refineRollbackFindings(openapiFindings, rollbackUsages);
        revisions.push(...rollback);
        notes.push(
          `rollback view (${formatRefs(rollbackUsages)}): ${rollback.length} request widening(s) the revision build sends are rollback-risk`,
        );
      }
    }
    if (exposed.length > 0) {
      const summary = refineExposedFindings(enumFindings, usages);
      revisions.push(...summary.revisions);
      notes.push(
        `reclassified ${summary.toSafe} exposed enum finding(s) to safe; ${summary.withEvidence} keep their class with client evidence`,
      );
    }
    const calls = usages.map((usage) => ({
      client: usage.client,
      api: usage.api,
      ref: usage.ref,
      operations: [
        ...usage.model.operations.filter((operation) => isCalled(usage, operation)),
        ...(usage.passedOn ?? []).flatMap(({ operations = [] }) => operations),
      ].map(({ method, path, pathPattern }) => ({ method, path, ...(pathPattern && { pathPattern }) })),
      ...(usage.passedOn?.some(({ operations }) => operations === undefined) ? { isIncomplete: true } : {}),
    }));
    return { layer: CLIENT_USAGE_LAYER, status: "ran", findings: [], notes, revisions, calls };
  },
});

/** Clients deployed with the server whose API has a request widening their revision build could send after a rollback. */
function getRollbackClients(clients: readonly ClientConfig[], findings: readonly Finding[]): ClientConfig[] {
  return clients.filter(
    (client) =>
      client.deployedWith === "revision" &&
      findings.some((finding) => finding.scope === client.api && isRollbackCandidate(finding)),
  );
}

/** The distinct branch targets of the exposed findings for one API. */
function getBranchTargets(exposed: { finding: Finding }[], api: string): BranchTarget[] {
  const targets = new Map<string, BranchTarget>();
  for (const { finding } of exposed) {
    for (const exposure of finding.exposure ?? []) {
      if (exposure.api !== api) continue;
      const target = toBranchTarget(finding.scope, exposure, finding.enumValues);
      targets.set(getBranchKey(target), target);
    }
  }
  return [...targets.values()];
}

function failed(error: string, notes: string[] = []): LayerResult {
  return { layer: CLIENT_USAGE_LAYER, status: "failed", error, findings: [], notes };
}

async function readClient(
  context: LayerContext<ClientUsageConfig>,
  client: ClientConfig,
  targets: BranchTarget[],
): Promise<Result<ClientOutcome>> {
  const refs = await resolveRefList(client.refs, {
    repoDir: context.repoDir,
    env: context.env,
    fetch: context.fetch,
  });
  if (!refs.ok) return refs;
  const usages: ClientRefUsage[] = [];
  const notes: string[] = [];
  for (const { ref, commit, resolver } of refs.value.refs) {
    const tree = await openRefTree({
      repoDir: context.repoDir,
      ref: commit ?? ref,
      label: ref,
      side: "base",
      tempRoot: context.tempDir,
    });
    if (!tree.ok) {
      const cause =
        resolver === undefined
          ? tree.error
          : `${resolver} resolved to ${ref} (${commit ?? ref}), which is not in the local clone`;
      return err(`${cause}; fetch the client refs (actions/checkout with fetch-depth: 0)`);
    }
    const usage = await readClientRef(tree.value, client, {
      targets,
      clientPaths: listClientPaths(context.config.clients),
    });
    if (!usage.ok) return err(`${ref}: ${usage.error}`);
    usages.push(usage.value.usage);
    notes.push(...usage.value.notes);
  }
  const counts = usages
    .map(
      (usage) =>
        usage.model.operations.filter((operation) => !operation.isPathOnly && !operation.isPossible).length,
    )
    .join("/");
  // Notes that do not name a ref repeat for every ref; one is enough.
  notes.splice(0, notes.length, ...new Set(notes));
  notes.unshift(
    `client "${client.name}" (API "${client.api}"): ${formatRefs(usages)}; ${counts} operation(s) read`,
    ...formatResolvers(client.name, refs.value),
  );
  return ok({ usages, notes });
}

type RefReadOptions = {
  targets: BranchTarget[];
  /** The generated clients of the configuration, each of which is read on its own. */
  clientPaths: ReadonlySet<string>;
};

const listClientPaths = (clients: readonly ClientConfig[]) =>
  new Set(clients.map((client) => client.generatedClient.path));

const SCRIPT_OR_COMPONENT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;

/**
 * The files whose exports the client passes on, directly or through others, with the operations that code in them may
 * request. A file that is not there, or that
 * makes a request without a path the reader can tell, may request any; one that requests nothing is left out.
 */
async function readPassedOnFiles(
  tree: RefTree,
  { path, text, clientPaths }: { path: string; text: string; clientPaths: ReadonlySet<string> },
): Promise<Result<PassedOnFile[]>> {
  const pending = readPassedOnModules(scanSource(text).s).map((specifier) => ({ from: path, specifier }));
  if (pending.length === 0) return ok([]);
  const paths = await tree.listFiles(["**/*"]);
  if (!paths.ok) return paths;
  const packages = await readClientPackages(tree);
  if (!packages.ok) return packages;
  const { findModules, isPackage } = createModuleFinder(paths.value, packages.value);
  const files: PassedOnFile[] = [];
  const seen = new Set([path]);
  for (const { from, specifier } of pending) {
    const modules = findModules(from, specifier);
    // Without manifests nothing tells a package from an alias that has no marker.
    const isLocal = /^\.\.?(?:\/|$)|^(?:@\/|[~#$])/.test(specifier) || packages.value !== undefined;
    if (modules.length === 0 && isLocal && !isPackage(specifier)) files.push({ path: specifier });
    for (const module of modules) {
      if (seen.has(module) || clientPaths.has(module) || !SCRIPT_OR_COMPONENT.test(module)) continue;
      seen.add(module);
      const read = await tree.readFile(module);
      if (!read.ok) return read;
      const { s, operations } = readPassedOnFile(read.value ?? "");
      if (operations === undefined) files.push({ path: module });
      else if (operations.length > 0) files.push({ path: module, operations });
      pending.push(...readPassedOnModules(s).map((next) => ({ from: module, specifier: next })));
    }
  }
  return ok(files);
}

async function readClientRef(
  tree: RefTree,
  client: ClientConfig,
  { targets, clientPaths }: RefReadOptions,
): Promise<Result<{ usage: ClientRefUsage; notes: string[] }>> {
  const path = client.generatedClient.path;
  const text = await tree.readFile(path);
  if (!text.ok) return text;
  if (text.value === null) return err(`generated client ${path} does not exist`);
  const model = readTypescriptClient(text.value);
  if (model.operations.length === 0) {
    return err(`no HTTP operation could be read from ${path}; is it a generated TypeScript client?`);
  }
  const [firstUnread] = model.unreadUrls;
  if (firstUnread !== undefined) {
    // An unread request would count as "not called" and turn its findings safe: fail closed instead.
    return err(
      `${model.unreadUrls.length} request URL(s) in ${path} could not be read, first "${firstUnread.text}" at line ${firstUnread.line}; their operations would count as not called`,
    );
  }
  const passedOn = await readPassedOnFiles(tree, { path, text: text.value, clientPaths });
  if (!passedOn.ok) return passedOn;
  const notes = model.operations
    .filter((operation) => operation.method === "*" && !operation.isPathOnly && !operation.isPossible)
    .map(
      (operation) =>
        `client "${client.name}" at ${tree.ref}: no HTTP method found for ${operation.path} (${path}:${operation.line}); it counts as called with every method`,
    );
  if (passedOn.value.length > 0) {
    notes.push(
      `client "${client.name}" at ${tree.ref}: ${path} passes on the exports of ${passedOn.value.map((file) => file.path).join(", ")}, which are not read; an operation that they may request keeps its class`,
    );
  }
  const usage: ClientRefUsage = {
    client: client.name,
    api: client.api,
    ref: tree.ref,
    commit: tree.commit,
    clientPath: path,
    model,
    ...(passedOn.value.length === 0 ? {} : { passedOn: passedOn.value }),
    ...(client.deployedWith === undefined ? {} : { deployedWith: client.deployedWith }),
  };
  if (client.sources !== undefined) {
    const sources = await readSources({ tree, globs: client.sources, clientPath: path, targets });
    if (!sources.ok) return sources;
    usage.sourceIdentifiers = sources.value.identifiers;
    usage.memberUses = sources.value.memberUses;
    usage.sources = sources.value.files;
    const packages = await readClientPackages(tree);
    if (!packages.ok) return packages;
    usage.packages = packages.value;
    usage.branches = sources.value.branches;
    if (sources.value.hasGeneratedClient) {
      notes.push(
        `client "${client.name}": sources match the generated client ${path}, which is not read as client code`,
      );
    }
  }
  return ok({ usage, notes });
}

type ReadSourcesOptions = { tree: RefTree; globs: string[]; clientPath: string; targets: BranchTarget[] };

type SourceReads = {
  identifiers: Set<string>;
  memberUses: Set<string>;
  branches: Map<string, { path: string; line: number }[]>;
  files: SourceFile[];
  /** A glob matched the generated client, which was left out. */
  hasGeneratedClient: boolean;
};

/** The client's own sources, their identifiers, and the lines that branch on each exposed enum. */
async function readSources({
  tree,
  globs,
  clientPath,
  targets,
}: ReadSourcesOptions): Promise<Result<SourceReads>> {
  const files = await tree.listFiles(globs);
  if (!files.ok) return files;
  const sources = files.value.filter((file) => file !== clientPath);
  if (sources.length === 0) return err(`sources ${globs.join(", ")} match no file`);
  const identifiers = new Set<string>();
  const memberUses = new Set<string>();
  const read: SourceFile[] = [];
  const branches = new Map(
    targets.map((target) => [getBranchKey(target), [] as { path: string; line: number }[]]),
  );
  for (const file of sources) {
    const text = await tree.readFile(file);
    if (!text.ok) return text;
    const content = text.value ?? "";
    read.push({ path: file, text: content });
    for (const identifier of readIdentifiers(content, file)) identifiers.add(identifier);
    for (const use of readMemberUses(content)) memberUses.add(use);
    for (const target of targets) {
      const sites = branches.get(getBranchKey(target)) ?? [];
      for (const line of findEnumBranches(content, target, file)) sites.push({ path: file, line });
    }
  }
  return ok({
    identifiers,
    memberUses,
    branches,
    files: read,
    hasGeneratedClient: sources.length < files.value.length,
  });
}
